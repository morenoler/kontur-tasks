import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { IdeaRow } from '../../db/src/discovery-schema.js'
import type { Idea, IdeaQuery, TimelineQuery } from '../../contracts/src/ideas.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { requireFeature } from './features.js'
import { paging } from './members.js'
import { projectVisible } from './permissions.js'
import { internalMember } from './teams.js'
import { discoveryMember, requireDiscovery, type DiscoveryAction } from './discovery-access.js'

export async function requireIdea(
  tx: Tx,
  actor: Context,
  id: string,
  action: DiscoveryAction = 'read',
  lock = false,
) {
  const ref = await tx.selectFrom('ideas').where('id', '=', id).select('project_id').executeTakeFirst()
  if (!ref) throw new Problem('NOT_FOUND')
  const config = await requireDiscovery(tx, actor, ref.project_id, action, lock)
  let query = tx.selectFrom('ideas').where('id', '=', id).selectAll()
  if (lock) query = query.forUpdate()
  const row = await query.executeTakeFirstOrThrow()
  return { row, config }
}

function cards(tx: Tx, actor: Context) {
  return tx
    .selectFrom('ideas as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .innerJoin('idea_types as t', 't.id', 'i.type_id')
    .leftJoin('users as u', (j) =>
      j.onRef('u.id', '=', 'i.owner_id').on(discoveryMember(sql`i.project_id`, sql`u.id`)),
    )
    .where(projectVisible(actor, 'p', true))
    .where('p.kind', '=', 'DISCOVERY')
    .selectAll('i')
    .select([
      'p.key as project_key',
      't.name as type_name',
      'u.name as owner_name',
      sql<string | null>`round(i.rice,2)::text`.as('rice_display'),
      sql<number>`(select count(*)::int from public.idea_votes v where v.tenant_id=i.tenant_id and v.idea_id=i.id)`.as(
        'votes',
      ),
      sql<boolean>`exists(select from public.idea_votes v where v.tenant_id=i.tenant_id and v.idea_id=i.id and v.user_id=${actor.user_id}::uuid)`.as(
        'voted',
      ),
    ])
}

const value = (raw: string | null) => (raw === null ? null : Number(raw))
function toCard(
  row: IdeaRow & {
    project_key: string
    type_name: string
    owner_name: string | null
    rice_display: string | null
    votes: number
    voted: boolean
  },
): Idea {
  const owner = row.owner_name === null ? null : { id: row.owner_id, name: row.owner_name }
  return {
    id: row.id,
    project_id: row.project_id,
    project_key: row.project_key,
    type_id: row.type_id,
    type_name: row.type_name,
    owner_id: owner?.id ?? null,
    owner,
    title: row.title,
    problem: row.problem,
    hypothesis: row.hypothesis,
    expected_effect: row.expected_effect,
    metric: row.metric,
    target: Number(row.target),
    actual: value(row.actual),
    measured_at: row.measured_at?.toISOString() ?? null,
    stage: row.stage,
    rejection_reason: row.rejection_reason,
    reach: row.reach,
    impact: value(row.impact) as Idea['impact'],
    confidence_pct: value(row.confidence_pct),
    effort: value(row.effort),
    rice: value(row.rice),
    rice_display: row.rice_display,
    rank_value: row.rank_value,
    fields: row.fields,
    start_date: row.start_date,
    end_date: row.end_date,
    mode: row.mode,
    level: row.level,
    votes: row.votes,
    voted: row.voted,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
    version: Number(row.version),
  }
}

export async function getIdea(tx: Tx, actor: Context, id: string) {
  internalMember(actor)
  await requireFeature(tx, actor, 'DISCOVERY')
  const item = await cards(tx, actor).where('i.id', '=', id).executeTakeFirst()
  if (!item) throw new Problem('NOT_FOUND')
  return toCard(item)
}

export async function listIdeas(
  tx: Tx,
  actor: Context,
  secret: string,
  input: IdeaQuery | TimelineQuery,
  project?: string,
) {
  internalMember(actor)
  await requireFeature(tx, actor, 'DISCOVERY')
  let query = cards(tx, actor)
  if ('projects' in input) {
    query = query.where('i.project_id', 'in', input.projects.split(','))
  } else {
    if (!project) throw new Problem('BAD_REQUEST')
    await requireDiscovery(tx, actor, project)
    query = query.where('i.project_id', '=', project)
    if (input.type_id) query = query.where('i.type_id', '=', input.type_id)
  }
  if (input.stage) query = query.where('i.stage', '=', input.stage)
  if (input.q)
    query = query.where(
      sql<boolean>`strpos(lower(i.title collate pg_catalog."pg_c_utf8"),${input.q.toLowerCase()})>0`,
    )
  const page = paging(actor, secret, 'idea.list', { ...input, project })
  const cursor = page.position<{ id: string; value: string | number | null }>()
  const ordering = 'projects' in input ? 'DATE' : (input.ordering ?? 'RICE')
  if (ordering === 'MANUAL') {
    if (cursor)
      query = query.where(sql<boolean>`(i.rank_value,i.id)>(${cursor.value}::integer,${cursor.id}::uuid)`)
    query = query.orderBy('i.rank_value')
  } else {
    const rice = ordering === 'RICE'
    const column = rice ? sql`i.rice` : sql`i.start_date`
    if (cursor) {
      const prior = rice ? sql`${cursor.value}::numeric` : sql`${cursor.value}::date`
      const after = rice ? sql`<` : sql`>`
      query = query.where(
        cursor.value === null
          ? sql<boolean>`(${column} is null and i.id>${cursor.id}::uuid)`
          : sql<boolean>`(${column} is null or ${column} ${after} ${prior} or (${column}=${prior} and i.id>${cursor.id}::uuid))`,
      )
    }
    query = query.orderBy(rice ? sql`i.rice desc nulls last` : sql`i.start_date asc nulls last`)
  }
  // The cursor carries the unrounded numeric string. A JS number would lose equal-looking fractions.
  const rows = await query
    .orderBy('i.id')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(rows, (row) => ({
    id: row.id,
    value: ordering === 'RICE' ? row.rice : ordering === 'MANUAL' ? row.rank_value : row.start_date,
  }))
  return { ...result, data: result.data.map(toCard) }
}
