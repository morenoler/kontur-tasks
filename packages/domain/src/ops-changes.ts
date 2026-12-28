import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ChangeWindowRow } from '../../db/src/ops-change-schema.js'
import type {
  ChangeParameters,
  NewChange,
  ChangeEdit,
  ChangeVote,
  ChangeVoter,
} from '../../contracts/src/ops-changes.js'
import { requiredApprovals } from '../../contracts/src/ops-change-options.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { requireOpsService } from './ops-services.js'
import { checkedParameters, approvalValid } from './ops-change-policy.js'
import { currentApprovers, getChange, readChange, type ChangeRecord } from './ops-change-read.js'

export type ChangeActions = {
  createOpsIssue: (
    tx: Tx,
    ctx: Context,
    projectId: string,
    code: 'CHANGE',
    summary: string,
    description: string,
  ) => Promise<{ id: string }>
  transitionOpsIssue: (
    tx: Tx,
    ctx: Context,
    issueId: string,
    code: 'RESERVE' | 'REVIEW' | 'START' | 'FINISH',
  ) => Promise<void>
  notifyChangeReview: (
    tx: Tx,
    actor: Context,
    issueId: string,
    eventId: string,
    ids: string[],
  ) => Promise<void>
}
export const nextVersion = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
export async function announceChange(tx: Tx, actor: Context, row: ChangeWindowRow, action: string) {
  const payload = { issue_id: row.issue_id, service_id: row.service_id, round: row.round, state: row.state }
  await audit(tx, actor, { target_type: 'change_window', target_id: row.id, action, changes: payload })
  return emitEvent(tx, {
    tenant_id: actor.tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'change_window',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: actor.trace_id,
    payload,
  })
}
function values(input: ChangeParameters) {
  return {
    service_id: input.service_id,
    environment: input.environment,
    artifact_ref: input.artifact_ref,
    risk: input.risk,
    start_at: new Date(input.start_at),
    end_at: new Date(input.end_at),
    verification_plan: input.verification_plan,
    rollback_plan: input.rollback_plan,
  }
}
function parameters(row: ChangeRecord): ChangeParameters {
  return {
    service_id: row.service_id,
    environment: row.environment,
    artifact_ref: row.artifact_ref,
    risk: row.risk,
    start_at: row.start_at.toISOString(),
    end_at: row.end_at.toISOString(),
    verification_plan: row.verification_plan,
    rollback_plan: row.rollback_plan,
    approver_ids: row.voters.map((v) => v.user_id),
  }
}

async function beginReview(
  tx: Tx,
  actor: Context,
  actions: ChangeActions,
  row: ChangeWindowRow,
  ids: string[],
) {
  if ((await currentApprovers(tx, actor, row, ids)).size !== ids.length)
    invalid('approver_ids', 'UNAVAILABLE')
  const { tenant_id, id: change_id, round } = row
  await tx
    .insertInto('change_rounds')
    .values({
      tenant_id,
      change_id,
      round,
      parameters: JSON.stringify({
        service_id: row.service_id,
        environment: row.environment,
        artifact_ref: row.artifact_ref,
        risk: row.risk,
        start_at: row.start_at.toISOString(),
        end_at: row.end_at.toISOString(),
        verification_plan: row.verification_plan,
        rollback_plan: row.rollback_plan,
      }),
    })
    .execute()
  await tx
    .insertInto('change_voters')
    .values(ids.map((user_id) => ({ tenant_id, change_id, round, user_id })))
    .execute()
  const event = await announceChange(tx, actor, row, 'change.review_requested')
  await actions.notifyChangeReview(tx, actor, row.issue_id, event, ids)
  return getChange(tx, actor, change_id)
}

export async function createChange(tx: Tx, actor: Context, actions: ChangeActions, input: NewChange) {
  const { summary, ...details } = input
  const proposed = checkedParameters(details, actor.user_id)
  const service = await requireOpsService(tx, actor, proposed.service_id, 'respond')
  const issue = await actions.createOpsIssue(tx, actor, service.project_id, 'CHANGE', summary, '')
  const row = await tx
    .insertInto('change_windows')
    .values({
      ...values(proposed),
      tenant_id: actor.tenant_id,
      project_id: service.project_id,
      issue_id: issue.id,
      author_id: actor.user_id,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return beginReview(tx, actor, actions, row, proposed.approver_ids)
}

export async function updateChange(
  tx: Tx,
  actor: Context,
  actions: ChangeActions,
  id: string,
  patch: ChangeEdit,
  version?: number,
) {
  const before = await readChange(tx, actor, id, 'respond', 'update')
  if (before.author_id !== actor.user_id) throw new Problem('FORBIDDEN')
  checkVersion(before.version, version)
  if (!['PENDING', 'REJECTED', 'RESERVED'].includes(before.state)) throw new Problem('CONFLICT')
  const proposed = checkedParameters({ ...parameters(before), ...patch }, actor.user_id)
  const target = await requireOpsService(tx, actor, proposed.service_id, 'respond')
  if (target.project_id !== before.project_id) invalid('service_id', 'PROJECT_MISMATCH')
  if (before.state === 'RESERVED') await actions.transitionOpsIssue(tx, actor, before.issue_id, 'REVIEW')
  else if (before.status !== 'CHANGE_REVIEW') throw new Problem('CONFLICT')
  const row = await tx
    .updateTable('change_windows')
    .where('id', '=', id)
    .set({ ...values(proposed), ...nextVersion, state: 'PENDING', round: before.round + 1 })
    .returningAll()
    .executeTakeFirstOrThrow()
  return beginReview(tx, actor, actions, row, proposed.approver_ids)
}

async function recordDecision(tx: Tx, before: ChangeRecord, state: 'PENDING' | 'REJECTED' | 'RESERVED') {
  try {
    // The database trigger takes the service lock before checking for
    // overlapping windows. A conflict rolls back the final vote as well.
    return await tx
      .updateTable('change_windows')
      .where('id', '=', before.id)
      .set({ ...nextVersion, state })
      .returningAll()
      .executeTakeFirstOrThrow()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23P01')
      throw new Problem('CONFLICT', [{ field: 'start_at', code: 'WINDOW_OVERLAP' }])
    throw error
  }
}
export async function voteChange(
  tx: Tx,
  actor: Context,
  actions: ChangeActions,
  id: string,
  decision: NonNullable<ChangeVoter['decision']>,
  input: ChangeVote,
  version?: number,
) {
  const before = await readChange(tx, actor, id, 'respond', 'update')
  if (before.author_id === actor.user_id || !before.voters.some((v) => v.user_id === actor.user_id))
    throw new Problem('FORBIDDEN')
  checkVersion(before.version, version)
  if (before.status !== 'CHANGE_REVIEW' || before.state !== 'PENDING') throw new Problem('CONFLICT')
  const saved = await tx
    .updateTable('change_voters')
    .where('change_id', '=', id)
    .where('round', '=', before.round)
    .where('user_id', '=', actor.user_id)
    .where('decision', 'is', null)
    .set({ ...nextVersion, decision, comment: input.comment ?? null, voted_at: sql<Date>`clock_timestamp()` })
    .returning('id')
    .executeTakeFirst()
  if (!saved) throw new Problem('CONFLICT')
  const voters = before.voters.map((v) => (v.user_id === actor.user_id ? { ...v, decision } : v))
  const final =
    decision === 'APPROVE' &&
    voters.filter((v) => v.decision === 'APPROVE').length === requiredApprovals(before.risk)
  if (final) {
    const eligible = await currentApprovers(
      tx,
      actor,
      before,
      voters.map((v) => v.user_id),
    )
    if (!approvalValid({ ...before, voters, eligible }))
      throw new Problem('CONFLICT', [{ field: 'approver_ids', code: 'APPROVALS_INVALID' }])
  }
  const row = await recordDecision(
    tx,
    before,
    decision === 'REJECT' ? 'REJECTED' : final ? 'RESERVED' : 'PENDING',
  )
  if (final) await actions.transitionOpsIssue(tx, actor, row.issue_id, 'RESERVE')
  await announceChange(
    tx,
    actor,
    row,
    decision === 'REJECT' ? 'change.rejected' : final ? 'change.reserved' : 'change.approved',
  )
  return getChange(tx, actor, id)
}
