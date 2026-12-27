import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SprintMembers } from '../../contracts/src/sprints.js'
import { boardSource } from './board-source.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { lockSprints } from './sprint-lock.js'
import { sprintSummary, type Iteration } from './sprint-read.js'
import { announce, snapshot, timestamp, touch } from './sprint-write.js'

export async function changeScope(
  tx: Tx,
  ctx: Context,
  sprint: Iteration,
  add: string[],
  remove: string[],
  at: Date,
) {
  if (!add.length && !remove.length) return sprint
  if (remove.length) {
    await snapshot(tx, ctx, sprint, 'LEAVE', at, remove)
    const result = await tx
      .updateTable('sprint_memberships')
      .set({ left_at: at, version: sql<string>`version+1` })
      .where('sprint_id', '=', sprint.id)
      .where('issue_id', 'in', remove)
      .where('left_at', 'is', null)
      .executeTakeFirst()
    if (Number(result.numUpdatedRows) !== remove.length) throw new Problem('CONFLICT')
  }
  if (add.length) {
    await sql`insert into public.sprint_memberships(tenant_id,sprint_id,issue_id,joined_at)
      select ${ctx.tenant_id}::uuid,${sprint.id}::uuid,member.id,${at}::timestamptz
      from unnest(${add}::uuid[]) as member(id) order by member.id`.execute(tx)
    await snapshot(tx, ctx, sprint, 'JOIN', at, add)
  }
  const result = await tx
    .updateTable('sprints')
    .set(touch)
    .where('id', '=', sprint.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, ctx, result, 'members')
  return result
}

export async function changeMembers(
  tx: Tx,
  ctx: Context,
  id: string,
  input: SprintMembers,
  version?: number,
) {
  const { add_ids: add, remove_ids: remove, from_sprint_id: from, from_version: prior } = input
  const ids = [...add, ...remove]
  if (!ids.length || new Set(ids).size !== ids.length) invalid('add_ids', 'EMPTY_OR_DUPLICATE')
  if (!!from !== (prior !== undefined) || (from && !add.length)) invalid('from_version', 'PAIR_REQUIRED')
  const { board, sprint, related } = await lockSprints(tx, ctx, id, from, ids)
  checkVersion(sprint.version, version)
  if (related) checkVersion(related.version, prior)
  const rows = await tx
    .selectFrom('issues as i')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .leftJoin('sprint_memberships as m', (j) =>
      j.onRef('m.issue_id', '=', 'i.id').on('m.left_at', 'is', null),
    )
    .select(['i.id', 'st.category', 'it.level', 'm.sprint_id'])
    .where('i.id', 'in', ids)
    .orderBy('i.id')
    .forUpdate('i')
    .execute()
  const entering = new Set(add)
  for (const row of rows) {
    if (row.level !== 0) invalid('issue_id', 'STANDARD_ISSUE_REQUIRED')
    if (entering.has(row.id)) {
      if (row.sprint_id !== (from ?? null) || row.category === 'DONE') throw new Problem('CONFLICT')
    } else if (row.sprint_id !== id) throw new Problem('CONFLICT')
  }
  if (add.length && !related) {
    const source = await boardSource(tx, ctx, board, new Date().toISOString())
    const matched = await tx
      .selectFrom('issues as i')
      .innerJoin('board_column_statuses as m', 'm.status_id', 'i.status_id')
      .where('m.board_id', '=', board.id)
      .where(source.contains)
      .where('i.id', 'in', add)
      .select('i.id')
      .execute()
    if (matched.length !== add.length) throw new Problem('CONFLICT')
  }
  const at = await timestamp(tx)
  const changed = related ? await changeScope(tx, ctx, related, [], add, at) : null
  const target = await changeScope(tx, ctx, sprint, add, remove, at)
  return {
    sprint: await sprintSummary(tx, ctx, target, board),
    source: changed ? await sprintSummary(tx, ctx, changed, board) : null,
  }
}
