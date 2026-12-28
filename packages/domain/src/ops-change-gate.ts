import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ChangeGate, ChangeResult, ChangeStart, ChangeTarget } from '../../contracts/src/ops-changes.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { currentApprovers, getChange, readChange, type ChangeRecord } from './ops-change-read.js'
import { checkGate } from './ops-change-policy.js'
import { announceChange, nextVersion, type ChangeActions } from './ops-changes.js'

async function verify(tx: Tx, actor: Context, row: ChangeRecord, target: ChangeTarget) {
  const eligible = await currentApprovers(
    tx,
    actor,
    row,
    row.voters.map((v) => v.user_id),
  )
  // clock_timestamp(), unlike transaction_timestamp(), includes time spent
  // waiting on another approver or a workflow lock.
  const current = await sql<{ at: Date }>`select clock_timestamp() as at`.execute(tx)
  const at = current.rows[0]!.at
  const gate = checkGate({ ...row, version: Number(row.version), eligible }, target, at)
  return { gate, at }
}
export async function changeGate(
  tx: Tx,
  actor: Context,
  id: string,
  target: ChangeTarget,
): Promise<ChangeGate> {
  const row = await readChange(tx, actor, id, 'respond', 'share')
  return (await verify(tx, actor, row, target)).gate
}

function requireApproval(gate: ChangeGate) {
  if (!gate.allowed) throw new Problem('CONFLICT', [{ field: 'gate', code: gate.reason }])
}
export async function startChange(
  tx: Tx,
  actor: Context,
  actions: ChangeActions,
  id: string,
  input: ChangeStart,
  version?: number,
) {
  const before = await readChange(tx, actor, id, 'respond', 'update')
  checkVersion(before.version, version)
  requireApproval((await verify(tx, actor, before, input)).gate)
  await actions.transitionOpsIssue(tx, actor, before.issue_id, 'START')
  // Recheck the deadline and current grants after the common transition
  // acquires its locks. Any rejection also rolls back the transition.
  const { gate, at } = await verify(tx, actor, before, input)
  requireApproval(gate)
  try {
    const row = await tx
      .updateTable('change_windows')
      .where('id', '=', id)
      .set({ ...nextVersion, state: 'RUNNING', started_at: at, run_id: input.run_id })
      .returningAll()
      .executeTakeFirstOrThrow()
    await announceChange(tx, actor, row, 'change.started')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505')
      throw new Problem('CONFLICT', [{ field: 'run_id', code: 'RUN_REUSED' }])
    throw error
  }
  return getChange(tx, actor, id)
}

export async function finishChange(
  tx: Tx,
  actor: Context,
  actions: ChangeActions,
  id: string,
  input: ChangeResult,
  version?: number,
) {
  const before = await readChange(tx, actor, id, 'respond', 'update')
  checkVersion(before.version, version)
  if (
    before.state !== 'RUNNING' ||
    before.status !== 'CHANGE_RUNNING' ||
    before.run_id !== input.run_id.toLowerCase()
  )
    throw new Problem('CONFLICT')
  // Verification and rollback results can legitimately arrive after the end
  // of a window. Only the original start is subject to that time boundary.
  await actions.transitionOpsIssue(tx, actor, before.issue_id, 'FINISH')
  const row = await tx
    .updateTable('change_windows')
    .where('id', '=', id)
    .set({
      ...nextVersion,
      state: input.outcome,
      finished_at: sql<Date>`clock_timestamp()`,
      result: input.details,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await announceChange(
    tx,
    actor,
    row,
    input.outcome === 'VERIFIED' ? 'change.verified' : 'change.rolled_back',
  )
  return getChange(tx, actor, id)
}
