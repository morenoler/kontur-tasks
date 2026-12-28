import { sql } from 'kysely'
import { boardInput } from '../../contracts/src/boards.js'
import { writeBoard } from '../../domain/src/board-settings.js'
import { randomUUID } from 'node:crypto'
import type { Config } from '../../adapters/src/config.js'
import type { Issue } from '../../contracts/src/types.js'
import { asMember, type Context } from '../../domain/src/context.js'
import { createIssue, lockProject, recordIssueChange } from '../../domain/src/issues.js'
import type { Db, Tx } from './index.js'
import { seedIssues } from './seed-issues.js'
import { smokeProjects } from './seed-projects.js'
import { seedSmoke, smoke } from './seed.js'

export const searchNow = '2026-03-10T12:00:00Z'
export const searchFixture = {
  'SHOP-42': '71000000-0000-4000-8000-000000000042',
  'SHOP-43': '71000000-0000-4000-8000-000000000043',
  'SHOP-44': '71000000-0000-4000-8000-000000000044',
} as const

// Historical import. AC-W4-01 has exactly two recorded transitions, including a direct
// close on March 1. Running today's workflow for that close would invent two more events.
async function historicalStatus(tx: Tx, ctx: Context, issue: Issue, code: 'DOING' | 'DONE', at: Date) {
  const status = await tx
    .selectFrom('statuses')
    .select('id')
    .where('code', '=', code)
    .executeTakeFirstOrThrow()
  const next = {
    status_id: status.id,
    resolution_id: code === 'DONE' ? smokeProjects.fixed : null,
    resolved_at: code === 'DONE' ? at : null,
  }
  const row = await tx
    .updateTable('issues')
    .set({ ...next, version: 2, updated_at: at })
    .where('id', '=', issue.id)
    .where('version', '=', '1')
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await recordIssueChange(
    tx,
    ctx,
    row,
    'issue.transitioned',
    { status_id: issue.status_id, resolution_id: null, resolved_at: null },
    next,
    { from: issue.status.code, to: code, resolution_id: next.resolution_id },
    at,
  )
}

/** A complete search dataset in its own local database, never on top of a smoke project. */
export async function seedSearch(db: Db, config: Config, password?: string): Promise<void> {
  await seedSmoke(db, config, password, 'search')
  await seedIssues(db, config)
  await asMember(
    db,
    { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() },
    async (tx, ctx) => {
      const project = await lockProject(tx, ctx, smokeProjects.north, true)
      const keys = Object.keys(searchFixture)
      const prior = await tx
        .selectFrom('issue_keys')
        .select(['key', 'issue_id', 'is_current'])
        .where('key', 'in', keys)
        .execute()
      if (prior.length) {
        // Preserve users' local edits and never repurpose an old key after a move.
        if (
          Object.entries(searchFixture).every(([key, id]) =>
            prior.some((row) => row.key === key && row.issue_id === id && row.is_current),
          )
        )
          return
        throw new Error('Existing issues conflict with the search fixture')
      }
      if (project.key !== 'SHOP' || Number(project.next_number) !== 42)
        throw new Error('Unexpected search fixture sequence')
      const priorities = await tx.selectFrom('priorities').select(['id', 'code']).execute()
      const priority = (code: string) => {
        const row = priorities.find((p) => p.code === code)
        if (!row) throw new Error('Missing standard priority')
        return row.id
      }
      const subtask = await tx
        .selectFrom('issue_types')
        .select('id')
        .where('code', '=', 'SUBTASK')
        .executeTakeFirstOrThrow()
      const first = await createIssue(
        tx,
        ctx,
        project.id,
        {
          type_id: smokeProjects.bug,
          summary: 'Платёж при полной оплате заказа',
          assignee_id: smoke.anna,
          due_date: '2026-03-09',
          priority_id: priority('HIGH'),
        },
        { id: searchFixture['SHOP-42'], at: new Date('2026-02-26T09:00:00Z') },
      )
      const second = await createIssue(
        tx,
        ctx,
        project.id,
        {
          type_id: subtask.id,
          parent_id: first.id,
          summary: 'Платёж в мобильном приложении',
          assignee_id: null,
          due_date: '2026-03-10',
          priority_id: priority('LOW'),
        },
        { id: searchFixture['SHOP-43'], at: new Date('2026-03-09T22:00:00Z') },
      )
      const third = await createIssue(
        tx,
        ctx,
        project.id,
        {
          type_id: smokeProjects.bug,
          summary: 'Проверить ответ банка при возврате',
          assignee_id: smoke.ivan,
          due_date: '2026-03-08',
          priority_id: priority('NORMAL'),
        },
        { id: searchFixture['SHOP-44'], at: new Date('2026-02-27T09:00:00Z') },
      )
      if (first.key !== 'SHOP-42' || second.key !== 'SHOP-43' || third.key !== 'SHOP-44')
        throw new Error('Unexpected search fixture sequence')
      await historicalStatus(tx, ctx, first, 'DOING', new Date('2026-03-09T12:00:00Z'))
      await historicalStatus(tx, ctx, third, 'DONE', new Date('2026-03-01T12:00:00Z'))
      await planningHistory(tx, ctx, project.id, first.id, second.id, third.id)
    },
  )
}

/** Import the pre-existing links and sprint membership without adding live edits
 * to the five historical issue events in the acceptance fixture. */
async function planningHistory(
  tx: Tx,
  ctx: Context,
  project_id: string,
  first: string,
  second: string,
  third: string,
) {
  const tenant_id = ctx.tenant_id
  await tx
    .insertInto('issue_links')
    .values({ tenant_id, source_id: first, target_id: second, kind: 'BLOCKS' })
    .execute()
  for (const [name, ids] of [
    ['2.1', [third]],
    ['2.2', [first, second]],
  ] as const) {
    const { id } = await tx
      .insertInto('releases')
      .values({ tenant_id, project_id, name })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('issue_releases')
      .values(
        ids.map((issue_id) => ({ tenant_id, project_id, issue_id, release_id: id, kind: 'FIX' as const })),
      )
      .execute()
  }
  const statuses = await tx
    .selectFrom('statuses as s')
    .innerJoin('project_statuses as p', 'p.status_id', 's.id')
    .where('p.project_id', '=', project_id)
    .select(['s.id', 's.category'])
    .execute()
  const board = await writeBoard(
    tx,
    ctx,
    boardInput.parse({
      name: 'SHOP · Спринты',
      project_id,
      kind: 'SCRUM',
      estimate_unit: 'COUNT',
      columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((name) => ({
        name,
        status_ids: statuses.filter((s) => s.category === name).map((s) => s.id),
      })),
    }),
  )
  for (const [issue_id, state, day, end] of [
    [third, 'CLOSED', '2026-02-28', '2026-03-02'],
    [first, 'ACTIVE', '2026-03-09', '2026-03-22'],
  ] as const) {
    const start = new Date(day + 'T09:00:00Z')
    const ends_at = new Date(end + 'T18:00:00Z')
    const closed_at = state === 'CLOSED' ? ends_at : null
    const { id: sprint_id } = await tx
      .insertInto('sprints')
      .values({
        tenant_id,
        board_id: board.id,
        name: 'SHOP · ' + day,
        state: 'ACTIVE',
        estimate_unit: 'COUNT',
        starts_at: start,
        started_at: start,
        ends_at,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('sprint_memberships')
      .values({ tenant_id, issue_id, sprint_id, joined_at: start, left_at: closed_at })
      .execute()
    const row = await tx
      .selectFrom('issues as i')
      .select([sql<Record<string, unknown>>`public.sprint_measure(i,'COUNT')`.as('measure')])
      .where('i.id', '=', issue_id)
      .executeTakeFirstOrThrow()
    const current = row.measure
    const initial = {
      ...current,
      status_id: statuses.find((s) => s.category === 'TODO')!.id,
      category: 'TODO',
      resolution_id: null,
    }
    const ref = { tenant_id, issue_id, sprint_id }
    await tx
      .insertInto('sprint_events')
      .values([
        { ...ref, event_type: 'START', occurred_at: start, before_data: null, after_data: initial },
        {
          ...ref,
          event_type: 'STATUS',
          occurred_at: new Date(closed_at ? '2026-03-01T12:00:00Z' : '2026-03-09T12:00:00Z'),
          before_data: initial,
          after_data: current,
        },
      ])
      .execute()
    if (closed_at) {
      await tx
        .insertInto('sprint_events')
        .values({
          ...ref,
          event_type: 'FINISH',
          occurred_at: closed_at,
          before_data: null,
          after_data: current,
        })
        .execute()
      await tx.updateTable('sprints').set({ state, closed_at }).where('id', '=', sprint_id).execute()
    }
  }
}
