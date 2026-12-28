import type { Tx } from '../../db/src/index.js'
import type { DialogueReason } from '../../contracts/src/portal-dialogues.js'
import type { Inference } from './ai-provider.js'
import type { AiRuntime } from './ai-settings.js'
import { type AiJob, holdTenant } from './ai-worker.js'
import { activeContext } from './context.js'
import { Problem } from './errors.js'
import { requireFeature } from './features.js'
import { activeOffering } from './service-catalog.js'
import { type Dialogue, increment, stopAnswer } from './dialogue-state.js'
import { passage, portalPolicy, questionTurn, selectSources } from './dialogue-context.js'

export type DialogueJob = AiJob & { dialogue_id: string }

// Recreate the customer context on each side of the network boundary. Neither
// an internal worker identity nor a previous answer can authorize a passage.
async function refresh(tx: Tx, row: Dialogue, runtime: AiRuntime) {
  if (!row.deadline || row.deadline.getTime() <= Date.now() || row.purge_after.getTime() <= Date.now())
    return 'UNAVAILABLE' as const
  try {
    const ctx = await activeContext(tx, {
      tenant_id: row.tenant_id,
      user_id: row.customer_id,
      trace_id: row.id,
    })
    await requireFeature(tx, ctx, 'SERVICE')
    const active = await portalPolicy(tx, ctx, runtime, row.project_id)
    if (!active || active.version !== Number(row.policy_version)) return 'UNAVAILABLE' as const
    const { slug } = await tx
      .selectFrom('portals')
      .where('id', '=', row.portal_id)
      .select('slug')
      .executeTakeFirstOrThrow()
    const service = await activeOffering(tx, ctx, slug, row.request_type_id, row.form_revision_id, 'PORTAL')
    const turn = await tx
      .selectFrom('service_dialogue_turns')
      .where('dialogue_id', '=', row.id)
      .where('position', '=', row.turn_count)
      .selectAll()
      .executeTakeFirstOrThrow()
    if (!turn.question) return 'SENSITIVE' as const
    const actual = await selectSources(tx, ctx, active, service, turn.question)
    if (typeof actual === 'string') return actual === 'NO_SOURCE' ? ('SOURCE_CHANGED' as const) : actual
    if (
      actual.sources.length !== turn.candidate_ids.length ||
      actual.sources.some((a, i) => a.revision_id !== turn.candidate_ids[i])
    )
      return 'SOURCE_CHANGED' as const
    return { id: turn.id, service: service.found.name, question: turn.question, actual }
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    return error.code === 'FORM_CHANGED' ? ('FORM_CHANGED' as const) : ('UNAVAILABLE' as const)
  }
}

export async function claimDialogue(
  tx: Tx,
  tenant: string,
  runtime: AiRuntime,
): Promise<DialogueJob | false | undefined> {
  await holdTenant(tx, tenant)
  const row = await tx
    .selectFrom('service_dialogues')
    .selectAll()
    .where('state', '=', 'QUEUED')
    .where('tenant_id', '=', tenant)
    .orderBy('updated_at')
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .limit(1)
    .executeTakeFirst()
  if (!row) return
  const current = await refresh(tx, row, runtime)
  if (typeof current === 'string') {
    await stopAnswer(tx, row.id, current)
    return false
  }
  const turn = questionTurn(runtime.deployment!, current.service, current.question, current.actual)
  const { version } = await tx
    .updateTable('service_dialogues')
    .where('id', '=', row.id)
    .set({ ...increment(), state: 'RUNNING', deadline: new Date(Date.now() + 90000) })
    .returning('version')
    .executeTakeFirstOrThrow()
  return { dialogue_id: row.id, id: current.id, version, turn }
}

export async function finishDialogue(
  tx: Tx,
  tenant: string,
  runtime: AiRuntime,
  job: DialogueJob,
  result: Inference,
) {
  await holdTenant(tx, tenant)
  const row = await tx
    .selectFrom('service_dialogues')
    .selectAll()
    .where('id', '=', job.dialogue_id)
    .where('state', '=', 'RUNNING')
    .where('version', '=', job.version)
    .forUpdate()
    .executeTakeFirst()
  if (!row) return
  const stop = async (reason: DialogueReason) => {
    await stopAnswer(tx, row.id, reason)
  }
  if (result.status !== 'OK') return stop('UNAVAILABLE')
  const current = await refresh(tx, row, runtime)
  if (typeof current === 'string') return stop(current)
  if (current.id !== job.id) return stop('UNAVAILABLE')
  const answer = passage(result.content, current.actual.sources)
  if (!answer) return stop('NO_SOURCE')
  await tx
    .updateTable('service_dialogue_turns')
    .where('id', '=', job.id)
    .set({ ...increment(), ...answer, candidate_ids: [] })
    .execute()
  await tx
    .updateTable('service_dialogues')
    .where('id', '=', row.id)
    .set({ ...increment(), state: 'ANSWERED', deadline: null })
    .execute()
}
