import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { IdeaNote } from '../../contracts/src/ideas.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { discoveryMember } from './discovery-access.js'
import { bumpIdea } from './ideas.js'
import { getIdea, requireIdea } from './idea-read.js'
import { paging } from './members.js'

export async function voteIdea(tx: Tx, actor: Context, id: string, voted: boolean, expected?: number) {
  const { row } = await requireIdea(tx, actor, id, 'contribute', true)
  checkVersion(row.version, expected)
  const user_id = actor.user_id
  const changed = voted
    ? await tx
        .insertInto('idea_votes')
        .values({ tenant_id: actor.tenant_id, idea_id: id, user_id })
        .onConflict((c) => c.columns(['tenant_id', 'idea_id', 'user_id']).doNothing())
        .returning('id')
        .executeTakeFirst()
    : await tx
        .deleteFrom('idea_votes')
        .where('idea_id', '=', id)
        .where('user_id', '=', user_id)
        .returning('id')
        .executeTakeFirst()
  if (changed) await bumpIdea(tx, actor, id, voted ? 'voted' : 'vote_removed')
  return getIdea(tx, actor, id)
}

export async function noteIdea(tx: Tx, actor: Context, id: string, note: IdeaNote, expected?: number) {
  const { row } = await requireIdea(tx, actor, id, 'contribute', true)
  checkVersion(row.version, expected)
  await bumpIdea(tx, actor, id, note.kind === 'COMMENT' ? 'commented' : 'observed', note.body)
  return getIdea(tx, actor, id)
}

export async function ideaEvents(tx: Tx, actor: Context, secret: string, idea: string, params: PageQuery) {
  const { row } = await requireIdea(tx, actor, idea)
  const page = paging(actor, secret, 'idea.events', { ...params, idea })
  const cursor = page.position<{ time: string; id: string }>()
  let query = tx
    .selectFrom('idea_events as e')
    .leftJoin('users as u', (j) =>
      j.onRef('u.id', '=', 'e.actor_id').on(discoveryMember(sql`${row.project_id}`, sql`u.id`)),
    )
    .where('e.idea_id', '=', idea)
    .select([
      'e.id',
      'e.action',
      'e.stage',
      'e.body',
      'e.created_at',
      'u.id as user_id',
      'u.name',
      sql<string>`e.created_at::text`.as('time'),
    ])
  if (cursor)
    query = query.where(
      sql<boolean>`(e.created_at<${cursor.time}::timestamptz or (e.created_at=${cursor.time}::timestamptz and e.id>${cursor.id}::uuid))`,
    )
  const list = page.finish(
    await query
      .orderBy('e.created_at', 'desc')
      .orderBy('e.id')
      .limit(page.size + 1)
      .execute(),
    (e) => ({ id: e.id, time: e.time }),
  )
  return {
    ...list,
    data: list.data.map((e) => ({
      id: e.id,
      action: e.action,
      stage: e.stage,
      body: e.body,
      actor: e.user_id ? { id: e.user_id, name: e.name! } : null,
      created_at: e.created_at.toISOString(),
    })),
  }
}

export async function ideaLinks(tx: Tx, actor: Context, secret: string, idea: string, params: PageQuery) {
  await requireIdea(tx, actor, idea)
  const page = paging(actor, secret, 'idea.links', { ...params, idea })
  const cursor = page.position<string>()
  let query = tx
    .selectFrom('idea_links as l')
    .innerJoin('ideas as other', (join) =>
      join.on(
        sql<boolean>`other.id=case when l.problem_id=${idea}::uuid then l.solution_id else l.problem_id end`,
      ),
    )
    .where((eb) => eb.or([eb('l.problem_id', '=', idea), eb('l.solution_id', '=', idea)]))
    .select([
      'other.id',
      'other.title',
      'other.stage',
      sql<'SOLUTION' | 'PROBLEM'>`case when l.problem_id=${idea}::uuid then 'SOLUTION' else 'PROBLEM' end`.as(
        'direction',
      ),
    ])
  if (cursor) query = query.where('other.id', '>', cursor)
  return page.finish(
    await query
      .orderBy('other.id')
      .limit(page.size + 1)
      .execute(),
    (other) => other.id,
  )
}

export async function linkSolution(
  tx: Tx,
  actor: Context,
  id: string,
  solution_id: string,
  remove: boolean,
  expected?: number,
) {
  const { row } = await requireIdea(tx, actor, id, 'edit', true)
  checkVersion(row.version, expected)
  if (remove) {
    const removed = await tx
      .deleteFrom('idea_links')
      .where('problem_id', '=', id)
      .where('solution_id', '=', solution_id)
      .returning('id')
      .executeTakeFirst()
    if (!removed) throw new Problem('NOT_FOUND')
    await bumpIdea(tx, actor, id, 'solution_removed')
    return
  }
  const solution = await tx
    .selectFrom('ideas')
    .where('id', '=', solution_id)
    .where('project_id', '=', row.project_id)
    .select('id')
    .executeTakeFirst()
  if (!solution) throw new Problem('NOT_FOUND')
  const cycle = await sql<{ cycle: boolean }>`with recursive reached(id) as (
    select ${solution_id}::uuid
    union
    select l.solution_id from public.idea_links l join reached r on r.id=l.problem_id
    where l.tenant_id=${actor.tenant_id}::uuid and l.project_id=${row.project_id}::uuid
  ) select exists(select from reached where id=${id}::uuid) as cycle`.execute(tx)
  if (cycle.rows[0]!.cycle) invalid('solution_id', 'CYCLE')
  const added = await tx
    .insertInto('idea_links')
    .values({ tenant_id: actor.tenant_id, project_id: row.project_id, problem_id: id, solution_id })
    .onConflict((c) => c.columns(['tenant_id', 'problem_id', 'solution_id']).doNothing())
    .returning('id')
    .executeTakeFirst()
  if (added) await bumpIdea(tx, actor, id, 'solution_added')
  return getIdea(tx, actor, id)
}
