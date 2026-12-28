import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { IdeaEventAction, IdeaRow } from '../../db/src/discovery-schema.js'
import type { IdeaPatch, NewIdea } from '../../contracts/src/ideas.js'
import { ideaTransitions } from '../../contracts/src/discovery-options.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkDiscoveryMembers, requireDiscovery } from './discovery-access.js'
import { ideaFieldValues } from './discovery-settings.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { getIdea, requireIdea } from './idea-read.js'
import { issueVisible } from './permissions.js'

type Current = Pick<IdeaRow, 'id' | 'stage' | 'version'>

async function recordIdea(
  tx: Tx,
  actor: Context,
  row: Current,
  action: IdeaEventAction,
  body: string | null = null,
) {
  const tenant_id = actor.tenant_id
  const actor_id = actor.user_id
  await tx
    .insertInto('idea_events')
    .values({ tenant_id, idea_id: row.id, actor_id, stage: row.stage, action, body })
    .execute()
  const changes = { version: Number(row.version), stage: row.stage }
  await audit(tx, actor, { action: 'idea.' + action, target_type: 'idea', target_id: row.id, changes })
  await emitEvent(tx, {
    tenant_id,
    actor_id,
    aggregate_type: 'idea',
    aggregate_id: row.id,
    aggregate_version: row.version,
    correlation_id: actor.trace_id,
    event_type: 'idea.' + action,
    payload: changes,
  })
}

export async function bumpIdea(tx: Tx, actor: Context, id: string, action: IdeaEventAction, body?: string) {
  const next = await tx
    .updateTable('ideas')
    .where('id', '=', id)
    .set({ version: sql`version+1`, updated_at: new Date() })
    .returning(['id', 'version', 'stage'])
    .executeTakeFirstOrThrow()
  await recordIdea(tx, actor, next, action, body)
  return Number(next.version)
}

async function checkType(tx: Tx, project: string, type: string) {
  const row = await tx
    .selectFrom('idea_types')
    .where('project_id', '=', project)
    .where('id', '=', type)
    .where('active', '=', true)
    .select('id')
    .executeTakeFirst()
  if (!row) invalid('type_id', 'UNAVAILABLE')
}

function dates(start?: string | null, end?: string | null) {
  if (start && end && end < start) invalid('end_date', 'INVALID_RANGE')
}

export async function createIdea(tx: Tx, actor: Context, project_id: string, input: NewIdea) {
  const config = await requireDiscovery(tx, actor, project_id, 'create', true)
  await checkType(tx, project_id, input.type_id)
  await checkDiscoveryMembers(tx, project_id, [input.owner_id], 'owner_id')
  dates(input.start_date, input.end_date)
  const fields = ideaFieldValues(config.fields, {}, input.fields)
  const rank_value =
    input.rank_value ??
    sql<number>`(select least(2147483647, coalesce(max(rank_value),0)::bigint+100)
    from public.ideas where tenant_id=${actor.tenant_id}::uuid and project_id=${project_id}::uuid)`
  const row = await tx
    .insertInto('ideas')
    .values({
      ...input,
      tenant_id: actor.tenant_id,
      project_id,
      created_by: actor.user_id,
      rank_value,
      fields,
    })
    .returning(['id', 'version', 'stage'])
    .executeTakeFirstOrThrow()
  await recordIdea(tx, actor, row, 'created')
  return getIdea(tx, actor, row.id)
}

async function lifecycle(tx: Tx, actor: Context, row: IdeaRow, input: IdeaPatch) {
  const stage = input.stage ?? row.stage
  if (stage !== row.stage && !ideaTransitions[row.stage].includes(stage)) invalid('stage', 'TRANSITION')
  if (stage === 'DELIVERING' && stage !== row.stage) {
    const link = await tx
      .selectFrom('idea_deliveries as d')
      .innerJoin('issues as i', 'i.id', 'd.issue_id')
      .where('d.idea_id', '=', row.id)
      .where(issueVisible(actor))
      .select('d.id')
      .limit(1)
      .executeTakeFirst()
    if (!link) invalid('stage', 'DELIVERY_REQUIRED')
  }
  const reason = input.rejection_reason === undefined ? row.rejection_reason : input.rejection_reason
  if (stage === 'REJECTED' && !reason) invalid('rejection_reason', 'REQUIRED')
  if (stage !== 'REJECTED' && input.rejection_reason) invalid('rejection_reason', 'UNEXPECTED')
  const actual = input.actual === undefined ? row.actual : input.actual
  const measured = input.measured_at === undefined ? row.measured_at : input.measured_at
  if (stage === 'MEASURED') {
    if (actual === null) invalid('actual', 'REQUIRED')
    if (!measured) invalid('measured_at', 'REQUIRED')
  } else if (actual !== null || measured !== null) invalid('stage', 'MEASUREMENT_UNAVAILABLE')
  return {
    stage,
    rejection_reason: stage === 'REJECTED' ? reason : null,
    actual,
    measured_at: measured ? new Date(measured) : null,
  }
}

export async function editIdea(tx: Tx, actor: Context, id: string, input: IdeaPatch, expected?: number) {
  const { row, config } = await requireIdea(tx, actor, id, 'edit', true)
  checkVersion(row.version, expected)
  if (input.type_id && input.type_id !== row.type_id) await checkType(tx, row.project_id, input.type_id)
  if (input.owner_id) await checkDiscoveryMembers(tx, row.project_id, [input.owner_id], 'owner_id')
  dates(
    input.start_date === undefined ? row.start_date : input.start_date,
    input.end_date === undefined ? row.end_date : input.end_date,
  )
  const fields = ideaFieldValues(config.fields, row.fields, input.fields)
  const state = await lifecycle(tx, actor, row, input)
  const result = await tx
    .updateTable('ideas')
    .set({ ...input, ...state, fields, version: sql`version+1`, updated_at: new Date() })
    .where('id', '=', id)
    .where('version', '=', row.version)
    .returning(['id', 'version', 'stage'])
    .executeTakeFirst()
  if (!result) throw new Problem('STALE_VERSION')
  await recordIdea(
    tx,
    actor,
    result,
    row.stage === result.stage ? 'updated' : 'stage_changed',
    state.rejection_reason,
  )
  return getIdea(tx, actor, id)
}
