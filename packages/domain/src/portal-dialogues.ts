import { randomUUID } from 'node:crypto'
import type { Tx } from '../../db/src/index.js'
import {
  maxTurns,
  type DialogueStart,
  type DialogueMessage,
  type DialogueTransfer,
} from '../../contracts/src/portal-dialogues.js'
import type { Context } from './context.js'
import type { AiRuntime, ActivePolicy } from './ai-settings.js'
import { audit } from './audit.js'
import { holdAccess, lockAccess } from './access.js'
import { Problem, checkVersion, invalid } from './errors.js'
import { activeOffering } from './service-catalog.js'
import { createPortalRequest } from './service-requests.js'
import { increment, receipt, ownDialogue, stopAnswer, review } from './dialogue-state.js'
import { visibleTurns, requestLink, reviewReason } from './dialogue-read.js'
import { portalPolicy, selectSources, reserveAnswer } from './dialogue-context.js'

type Service = Awaited<ReturnType<typeof activeOffering>>
async function prepare(
  tx: Tx,
  ctx: Context,
  service: Service,
  active: ActivePolicy | undefined,
  dialogue_id: string,
  question: string,
  position: number,
) {
  const id = randomUUID()
  const selection = await selectSources(tx, ctx, active, service, question)
  const reason =
    typeof selection === 'string'
      ? selection
      : await reserveAnswer(tx, ctx, selection.active, dialogue_id, id)
  const candidate_ids =
    reason || typeof selection === 'string' ? [] : selection.sources.map((s) => s.revision_id)
  const next = reason
    ? review(reason)
    : { state: 'QUEUED' as const, reason: null, deadline: new Date(Date.now() + 90000) }
  const message = {
    id,
    tenant_id: ctx.tenant_id,
    dialogue_id,
    position,
    candidate_ids,
    question: reason === 'SENSITIVE' ? null : question,
    article_id: null,
    revision_id: null,
    quote: null,
  }
  return { next, message }
}

export async function startDialogue(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  slug: string,
  input: DialogueStart,
) {
  await holdAccess(tx, ctx)
  const service = await activeOffering(tx, ctx, slug, input.request_type_id, input.form_revision_id, 'PORTAL')
  const { portal, found } = service
  const active = await portalPolicy(tx, ctx, runtime, found.project_id)
  const id = randomUUID()
  const { next, message } = await prepare(tx, ctx, service, active, id, input.question, 1)
  const row = await tx
    .insertInto('service_dialogues')
    .values({
      id,
      tenant_id: ctx.tenant_id,
      customer_id: ctx.user_id,
      portal_id: portal.id,
      brand_id: portal.brand_id,
      project_id: found.project_id,
      request_type_id: found.id,
      form_revision_id: found.form_revision_id,
      policy_version: active?.version ?? null,
      turn_count: 1,
      ...next,
      purge_after: new Date(Date.now() + (active?.policy.retention_hours ?? 1) * 3600000),
      request_id: null,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await tx.insertInto('service_dialogue_turns').values(message).execute()
  return receipt(row)
}

export async function nextQuestion(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  slug: string,
  id: string,
  input: DialogueMessage,
  version?: number,
) {
  await holdAccess(tx, ctx)
  const row = await ownDialogue(tx, ctx, slug, id, true)
  if (row.state !== 'ANSWERED') throw new Problem('CONFLICT')
  checkVersion(row.version, version)
  if (row.turn_count >= maxTurns) return receipt(await stopAnswer(tx, id, 'LIMIT'))
  const service = await activeOffering(tx, ctx, slug, row.request_type_id, row.form_revision_id, 'PORTAL')
  const active = await portalPolicy(tx, ctx, runtime, row.project_id)
  if (!active || active.version !== Number(row.policy_version))
    return receipt(await stopAnswer(tx, id, 'UNAVAILABLE'))
  if (!(await visibleTurns(tx, row)).at(-1)?.answer)
    return receipt(await stopAnswer(tx, id, 'SOURCE_CHANGED'))
  const turn_count = row.turn_count + 1
  const { next, message } = await prepare(tx, ctx, service, active, id, input.question, turn_count)
  await tx.insertInto('service_dialogue_turns').values(message).execute()
  const updated = await tx
    .updateTable('service_dialogues')
    .where('id', '=', id)
    .set({ ...next, ...increment(), turn_count })
    .returningAll()
    .executeTakeFirstOrThrow()
  return receipt(updated)
}

export async function transferDialogue(tx: Tx, ctx: Context, slug: string, id: string, version?: number) {
  await holdAccess(tx, ctx)
  const row = await ownDialogue(tx, ctx, slug, id, true)
  if (row.state === 'TRANSFERRED' || row.state === 'REVIEW') return receipt(row)
  checkVersion(row.version, version)
  return receipt(await stopAnswer(tx, id, 'BY_CUSTOMER'))
}

async function keepSelected(tx: Tx, id: string, selected: string[], hideAnswers: string[]) {
  let discard = tx.deleteFrom('service_dialogue_turns').where('dialogue_id', '=', id)
  if (selected.length) discard = discard.where('id', 'not in', selected)
  await discard.execute()
  if (hideAnswers.length)
    await tx
      .updateTable('service_dialogue_turns')
      .where('dialogue_id', '=', id)
      .where('id', 'in', hideAnswers)
      .set({ article_id: null, revision_id: null, quote: null, candidate_ids: [] })
      .execute()
}

export async function confirmDialogue(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  slug: string,
  id: string,
  input: DialogueTransfer,
  version?: number,
) {
  await lockAccess(tx, ctx)
  const row = await ownDialogue(tx, ctx, slug, id, true)
  // The database link survives new command keys, an old If-Match value, an
  // expired transcript and a deactivated service. Only its owner may replay it.
  if (row.request_id) return requestLink(tx, ctx, slug, row.request_id)
  checkVersion(row.version, version)
  const { shared_turn_ids, ...form } = input
  if (form.request_type_id.toLowerCase() !== row.request_type_id) invalid('request_type_id')
  const service = await activeOffering(tx, ctx, slug, row.request_type_id, form.form_revision_id, 'PORTAL')
  const turns = await visibleTurns(tx, row)
  const reason = await reviewReason(tx, ctx, runtime, row, service, turns)
  if (!reason) throw new Problem('CONFLICT')
  const chosen = shared_turn_ids.map((value) => value.toLowerCase())
  if (chosen.some((key) => !turns.some((t) => t.id === key))) invalid('shared_turn_ids')
  const ticket = await createPortalRequest(tx, ctx, slug, form)
  await keepSelected(
    tx,
    id,
    chosen,
    turns.filter((t) => !t.answer).map((t) => t.id),
  )
  await tx
    .updateTable('service_dialogues')
    .where('id', '=', id)
    .set({
      ...increment(),
      state: 'TRANSFERRED',
      reason,
      request_id: ticket.id,
      deadline: null,
      form_revision_id: form.form_revision_id,
    })
    .execute()
  await audit(tx, ctx, {
    action: 'dialogue.transferred',
    target_type: 'service_request',
    target_id: ticket.id,
    changes: { reason, shared_turns: chosen.length },
  })
  return { id: ticket.id, key: ticket.key }
}
