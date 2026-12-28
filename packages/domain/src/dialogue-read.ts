import type { Tx } from '../../db/src/index.js'
import type {
  PortalDialogue,
  DialogueReason,
  DialogueTranscript,
  DialogueLink,
} from '../../contracts/src/portal-dialogues.js'
import { questionVisible, type FormInput } from '../../contracts/src/forms.js'
import type { Context } from './context.js'
import { holdAccess } from './access.js'
import { Problem } from './errors.js'
import type { AiRuntime } from './ai-settings.js'
import { agentRequest, requirePortal, visibleRequests } from './service-access.js'
import { currentOffering, exposedForm } from './service-catalog.js'
import { ownDialogue, receipt, type Dialogue } from './dialogue-state.js'
import { portalPolicy } from './dialogue-context.js'

export async function requestLink(tx: Tx, ctx: Context, slug: string, id: string): Promise<DialogueLink> {
  const portal = await requirePortal(tx, ctx, slug)
  const link = await visibleRequests(tx, ctx, portal)
    .where('sr.id', '=', id)
    .where('sr.requester_id', '=', ctx.user_id)
    .select(['sr.id', 'i.key'])
    .executeTakeFirst()
  if (!link) throw new Problem('NOT_FOUND')
  return link
}

export async function visibleTurns(tx: Tx, row: Dialogue): Promise<DialogueTranscript['turns']> {
  if (row.purge_after.getTime() <= Date.now()) return []
  // Only the very same public revision may authorize its excerpt. Do not
  // project unpublished titles, new editions or organization-only material.
  const turns = await tx
    .selectFrom('service_dialogue_turns as t')
    .leftJoin('knowledge_articles as a', (j) =>
      j
        .onRef('t.article_id', '=', 'a.id')
        .onRef('t.revision_id', '=', 'a.published_revision_id')
        .on('a.brand_id', '=', row.brand_id)
        .on('a.project_id', '=', row.project_id)
        .on('a.portal_id', '=', row.portal_id),
    )
    .leftJoin('article_revisions as r', (j) =>
      j.onRef('a.published_revision_id', '=', 'r.id').on('r.audience', '=', 'BRAND'),
    )
    .where('t.dialogue_id', '=', row.id)
    .where('t.question', 'is not', null)
    .select([
      't.id',
      't.created_at',
      't.question',
      't.quote',
      'r.article_id',
      'r.id as revision_id',
      'r.title',
    ])
    .orderBy('t.position')
    .execute()
  return turns.map(({ id, created_at, question, quote, article_id, revision_id, title }) => ({
    id,
    created_at: created_at.toISOString(),
    question: question!,
    answer: quote && article_id && revision_id && title ? { article_id, revision_id, title, quote } : null,
  }))
}

export async function readTranscript(tx: Tx, ctx: Context, id: string): Promise<DialogueTranscript> {
  await holdAccess(tx, ctx)
  const request = await agentRequest(tx, ctx, id)
  const row = await tx
    .selectFrom('service_dialogues')
    .where('request_id', '=', id)
    .where('project_id', '=', request.project_id)
    .where('customer_id', '=', request.requester_id)
    .where('portal_id', '=', request.portal_id)
    .where('purge_after', '>', new Date())
    .selectAll()
    .executeTakeFirst()
  if (!row) return { turns: [], purge_after: null }
  return { turns: await visibleTurns(tx, row), purge_after: row.purge_after.toISOString() }
}

type CurrentService = Awaited<ReturnType<typeof currentOffering>>
function prefill({ found }: CurrentService, turns: DialogueTranscript['turns']) {
  const form = exposedForm(found.schema, found.form_revision_id)
  const answers: FormInput['answers'] = {}
  const text = turns[0]?.question
  if (text) {
    for (const q of found.schema.questions) {
      if (!questionVisible(q, answers)) continue
      if (q.target === 'summary')
        answers[q.key] = text
          .replace(/\s+/gu, ' ')
          .slice(0, 255)
          .replace(/[\uD800-\uDBFF]$/u, '')
          .trim()
      if (q.target === 'description') answers[q.key] = text
    }
  }
  return { form, name: found.name, answers }
}

export async function reviewReason(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  row: Dialogue,
  current: CurrentService,
  turns: DialogueTranscript['turns'],
): Promise<DialogueReason | null> {
  if (row.form_revision_id !== current.found.form_revision_id) return 'FORM_CHANGED'
  if (row.reason) return row.reason
  if (row.deadline && row.deadline.getTime() <= Date.now()) return 'UNAVAILABLE'
  if (row.state === 'ANSWERED' && !turns.at(-1)?.answer) return 'SOURCE_CHANGED'
  const active = await portalPolicy(tx, ctx, runtime, row.project_id)
  if (!active || active.version !== Number(row.policy_version)) return 'UNAVAILABLE'
  return null
}

export async function readDialogue(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  slug: string,
  id: string,
): Promise<PortalDialogue> {
  await holdAccess(tx, ctx)
  const row = await ownDialogue(tx, ctx, slug, id)
  const turns = await visibleTurns(tx, row)
  const result = {
    ...receipt(row),
    request_type_id: row.request_type_id,
    reason: row.reason,
    purge_after: row.purge_after.toISOString(),
    turns,
    draft: null,
    request: null,
  }
  if (row.request_id) return { ...result, request: await requestLink(tx, ctx, slug, row.request_id) }
  const current = await currentOffering(tx, ctx, slug, row.request_type_id, 'PORTAL')
  const reason = await reviewReason(tx, ctx, runtime, row, current, turns)
  if (!reason) return result
  return { ...result, state: 'REVIEW', reason, draft: prefill(current, turns) }
}
