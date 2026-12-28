import { createHmac } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SprintComplete, SprintPreview } from '../../contracts/src/sprints.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { canonicalJson } from './pagination.js'
import { lockSprints, participants } from './sprint-lock.js'
import { changeScope } from './sprint-members.js'
import { readSprint, sprintRef, sprintSummary, type Iteration, type SprintBoard } from './sprint-read.js'
import { announce, insertSprint, snapshot, timestamp, touch } from './sprint-write.js'

async function calculate(
  tx: Tx,
  ctx: Context,
  secret: string,
  sprint: Iteration,
  board: SprintBoard,
  lock: boolean,
): Promise<SprintPreview> {
  if (sprint.state !== 'ACTIVE') throw new Problem('CONFLICT')
  const rows = await participants(tx, ctx, sprint.id, lock)
  const state = {
    action: 'sprint.complete',
    tenant: ctx.tenant_id,
    actor: ctx.user_id,
    id: sprint.id,
    version: sprint.version,
    issues: rows.map((row) => [row.id, row.version, row.level, row.done]),
  }
  const preview_token = createHmac('sha256', secret).update(canonicalJson(state)).digest('hex')
  const ref = ({ id, key, summary }: (typeof rows)[number]) => ({ id, key, summary })
  return {
    sprint: await sprintSummary(tx, ctx, sprint, board),
    preview_token,
    done: rows.filter((row) => row.level === 0 && row.done).map(ref),
    remaining: rows.filter((row) => row.level === 0 && !row.done).map(ref),
    blockers: rows.filter((row) => row.level === -1 && !row.done).map(ref),
  }
}

export async function completion(tx: Tx, ctx: Context, secret: string, id: string) {
  const { sprint, board } = await readSprint(tx, ctx, id, true)
  return calculate(tx, ctx, secret, sprint, board, false)
}

export async function completeSprint(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  input: SprintComplete,
  version?: number,
) {
  const dest = input.destination
  const { sprint, board, related } = await lockSprints(
    tx,
    ctx,
    id,
    dest.kind === 'PLANNED' ? dest.id : undefined,
  )
  const preview = await calculate(tx, ctx, secret, sprint, board, true)
  if (preview.preview_token !== input.preview_token || preview.blockers.length) throw new Problem('CONFLICT')
  checkVersion(sprint.version, version)
  if (dest.kind === 'PLANNED') {
    if (related?.state !== 'PLANNED') throw new Problem('CONFLICT')
    checkVersion(related.version, dest.version)
  }
  const rest = preview.remaining.map((row) => row.id)
  if (!rest.length && dest.kind !== 'BACKLOG') invalid('destination', 'NO_REMAINDER')
  const target = dest.kind === 'NEW' ? await insertSprint(tx, ctx, board, dest) : related
  const closed_at = await timestamp(tx)
  await snapshot(tx, ctx, sprint, 'FINISH', closed_at)
  await tx
    .updateTable('sprint_memberships')
    .set({ left_at: closed_at, version: sql<string>`version+1` })
    .where('sprint_id', '=', id)
    .where('left_at', 'is', null)
    .execute()
  const closed = await tx
    .updateTable('sprints')
    .set({ ...touch, closed_at, state: 'CLOSED' })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, ctx, closed, 'closed')
  const moved = target ? await changeScope(tx, ctx, target, rest, [], closed_at) : null
  return {
    sprint: await sprintSummary(tx, ctx, closed, board),
    destination: moved ? sprintRef(moved, board) : null,
  }
}
