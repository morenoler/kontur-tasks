import { ordinaryType } from '../../contracts/src/ops-options.js'
import { filterVisible } from './filter-access.js'
import { boardFilterVisible } from './board-source.js'
import { screenFields } from './issue-fields.js'
import { issueReleaseRefs } from './release-read.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { Home, Issue, IssueDetail, IssueLink, IssueRef } from '../../contracts/src/types.js'
import { commentVisible, issueVisible, permissionsFor, projectVisible } from './permissions.js'
import { projectRows, projectCards } from './projects.js'
import { Problem } from './errors.js'

/** One indexed query per page. Never resolve a reference before checking its current visibility. */
// Siblings cloned in one transaction share now(). Use their allocated
// sequence as the tie-breaker, including across a decimal digit boundary.
export function childSequence(alias: 'child' | 'i') {
  return sql<number>`split_part(${sql.id(alias)}.key,'-',2)::numeric`
}

export function issueRows(tx: Tx, ctx: Context, activeOnly: boolean | 'archived-project' = true) {
  return tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .innerJoin('statuses as st', 'st.id', 'i.status_id')
    .innerJoin('priorities as pr', 'pr.id', 'i.priority_id')
    .leftJoin('users as assignee', 'assignee.id', 'i.assignee_id')
    .leftJoin('issues as parent', (j) =>
      j.onRef('parent.id', '=', 'i.parent_id').on(issueVisible(ctx, 'parent', activeOnly)),
    )
    .where(issueVisible(ctx, 'i', activeOnly))
    .select([
      'i.id',
      'i.key',
      'i.summary',
      'i.project_id',
      'i.type_id',
      'i.status_id',
      'i.priority_id',
      'i.assignee_id',
      'i.due_date',
      'i.flagged',
      'parent.id as parent_id',
      sql<number>`i.version::float8`.as('version'),
      sql<number | null>`i.points::float8`.as('points'),
      sql<
        Issue['type']
      >`jsonb_build_object('id',it.id,'code',it.code,'name',it.name,'name_en',it.name_en,'level',it.level)`.as(
        'type',
      ),
      sql<
        Issue['status']
      >`jsonb_build_object('id',st.id,'code',st.code,'name',st.name,'name_en',st.name_en,'category',st.category)`.as(
        'status',
      ),
      sql<
        Issue['priority']
      >`jsonb_build_object('id',pr.id,'code',pr.code,'name',pr.name,'name_en',pr.name_en)`.as('priority'),
      sql<
        Issue['assignee']
      >`case when assignee.id is not null then jsonb_build_object('id',assignee.id,'name',assignee.name) end`.as(
        'assignee',
      ),
      sql<
        string[]
      >`array(select l.label from public.issue_labels l where l.tenant_id=i.tenant_id and l.issue_id=i.id order by l.label)`.as(
        'labels',
      ),
      sql<string>`to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('updated_at'),
    ])
}

/** The caller already checked the current issue. Resolve all permitted peers in one query. */
export async function visibleLinks(
  tx: Tx,
  ctx: Context,
  id: string,
  writable: boolean,
  linkId?: string,
  archivedProject = false,
): Promise<IssueLink[]> {
  let query = tx
    .selectFrom('issue_links as l')
    .innerJoin('issues as peer', (j) =>
      j.on(sql<boolean>`peer.id = case when l.source_id=${id}::uuid then l.target_id else l.source_id end`),
    )
    .innerJoin('project_access as member', 'member.project_id', 'peer.project_id')
    .where('member.user_id', '=', ctx.user_id)
    .where('l.tenant_id', '=', ctx.tenant_id)
    .where((eb) => eb.or([eb('l.source_id', '=', id), eb('l.target_id', '=', id)]))
    .where(issueVisible(ctx, 'peer', archivedProject ? 'archived-project' : true))
    .select([
      'l.id',
      'l.version',
      'l.kind',
      'l.source_id',
      'peer.id as peer_id',
      'peer.key',
      'peer.summary',
      'member.role',
      'member.allows',
      'member.denies',
    ])
  if (linkId) query = query.where('l.id', '=', linkId)
  const rows = await query.orderBy('l.created_at').orderBy('l.id').execute()
  return rows.map((row) => ({
    id: row.id,
    version: Number(row.version),
    kind: row.kind,
    direction: row.kind === 'RELATES' ? 'BOTH' : row.source_id === id ? 'OUTGOING' : 'INCOMING',
    issue: { id: row.peer_id, key: row.key, summary: row.summary },
    can_remove: writable && permissionsFor(row).includes('issue.link'),
  }))
}

export async function getIssue(
  tx: Tx,
  ctx: Context,
  lookup: { id: string } | { key: string },
): Promise<IssueDetail> {
  let rows = issueRows(tx, ctx, false)
  if ('id' in lookup) rows = rows.where('i.id', '=', lookup.id)
  else {
    const key = lookup.key.toUpperCase()
    if (!/^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,18}$/.test(key)) throw new Problem('NOT_FOUND')
    rows = rows.where(
      'i.id',
      '=',
      tx
        .selectFrom('issue_keys')
        .select('issue_id')
        .where('tenant_id', '=', ctx.tenant_id)
        .where('key', '=', key),
    )
  }
  const row = await rows
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .innerJoin('project_access as pm', 'pm.project_id', 'p.id')
    .innerJoin('users as creator', 'creator.id', 'i.creator_id')
    .innerJoin('users as reporter', 'reporter.id', 'i.reporter_id')
    .leftJoin('resolutions as res', 'res.id', 'i.resolution_id')
    .leftJoin('security_levels as sl', (j) =>
      j.on(
        sql<boolean>`sl.id = case when it.level=-1 then parent.security_level_id else i.security_level_id end`,
      ),
    )
    .where('pm.user_id', '=', ctx.user_id)
    .select([
      'i.description',
      'sl.id as security_level_id',
      sql<
        IssueDetail['security_level']
      >`case when sl.id is not null then jsonb_build_object('id',sl.id,'name',sl.name) end`.as(
        'security_level',
      ),
      'i.start_date',
      'i.created_at',
      'i.resolution_id',
      'i.resolved_at',
      'i.reporter_id',
      'i.creator_id',
      'i.remaining_seconds',
      sql<number>`(SELECT coalesce(sum(w.seconds),0)::float8 FROM public.worklogs w WHERE w.tenant_id=i.tenant_id AND w.issue_id=i.id AND w.deleted_at IS NULL)`.as(
        'spent_seconds',
      ),
      'i.original_seconds',
      sql<
        IssueDetail['components']
      >`coalesce((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'active',c.active) ORDER BY ic.position)
         FROM public.issue_components ic JOIN public.components c ON (c.tenant_id,c.id)=(ic.tenant_id,ic.component_id)
         WHERE ic.tenant_id=i.tenant_id AND ic.issue_id=i.id),'[]'::jsonb)`.as('components'),
      'creator.name as creator_name',
      'reporter.name as reporter_name',
      'pm.role',
      'pm.allows',
      'pm.denies',
      'i.archived_at',
      'p.archived_at as project_archived',
      sql<
        IssueDetail['resolution']
      >`case when res.id is not null then jsonb_build_object('id',res.id,'code',res.code,'name',res.name,'name_en',res.name_en) end`.as(
        'resolution',
      ),
      sql<IssueRef | null>`case when parent.id is not null then jsonb_build_object('id',parent.id,'key',parent.key,'summary',parent.summary) end`.as(
        'parent',
      ),
      sql<boolean>`exists(select 1 from public.issue_watchers w where w.tenant_id=i.tenant_id and w.issue_id=i.id and w.user_id=${ctx.user_id}::uuid)`.as(
        'watching',
      ),
      sql<boolean>`exists(select 1 from public.issue_votes v where v.tenant_id=i.tenant_id and v.issue_id=i.id and v.user_id=${ctx.user_id}::uuid)`.as(
        'voted',
      ),
      sql<number>`(select count(*)::int from public.issue_votes v where v.tenant_id=i.tenant_id and v.issue_id=i.id)`.as(
        'vote_count',
      ),
      sql<boolean>`exists(select 1 from public.favorites f where f.tenant_id=i.tenant_id and f.issue_id=i.id and f.user_id=${ctx.user_id}::uuid)`.as(
        'favorite',
      ),
    ])
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const {
    role,
    allows,
    denies,
    archived_at,
    project_archived,
    creator_name,
    creator_id,
    reporter_name,
    created_at,
    resolved_at,
    original_seconds,
    remaining_seconds,
    ...data
  } = row
  const children = await tx
    .selectFrom('issues as child')
    .select(['child.id', 'child.key', 'child.summary'])
    .where('child.parent_id', '=', row.id)
    .where(issueVisible(ctx, 'child', project_archived ? 'archived-project' : true))
    .orderBy('child.created_at')
    .orderBy(childSequence('child'))
    .execute()
  const actions = permissionsFor({ role, allows, denies }, !!(archived_at || project_archived))
  const permissions = ordinaryType(data.type)
    ? actions
    : actions.filter(
        (a) =>
          ![
            'issue.move',
            'issue.delete',
            'issue.archive',
            'issue.transition',
            'issue.close',
            'issue.resolve',
          ].includes(a),
      )
  return {
    ...data,
    releases: await issueReleaseRefs(tx, row.id),
    custom_fields: await screenFields(
      tx,
      ctx,
      { project_id: data.project_id, type_id: data.type_id, issue_id: row.id },
      'VIEW',
    ),
    created_at: created_at.toISOString(),
    resolved_at: resolved_at?.toISOString() ?? null,
    original_seconds: original_seconds === null ? null : Number(original_seconds),
    remaining_seconds: remaining_seconds === null ? null : Number(remaining_seconds),
    permissions,
    archived_at: (archived_at ?? project_archived)?.toISOString() ?? null,
    links: await visibleLinks(
      tx,
      ctx,
      row.id,
      permissions.includes('issue.link'),
      undefined,
      !!project_archived,
    ),
    creator: { id: creator_id, name: creator_name },
    reporter: { id: row.reporter_id, name: reporter_name },
    children,
  }
}

export async function getHome(tx: Tx, ctx: Context): Promise<Home> {
  const issues = await issueRows(tx, ctx)
    .where('i.assignee_id', '=', ctx.user_id)
    .where('st.category', '!=', 'DONE')
    .orderBy('i.due_date', 'asc')
    .orderBy('i.updated_at', 'desc')
    .orderBy('i.id')
    .limit(50)
    .execute()
  const recent = await projectRows(tx, ctx, true)
    .innerJoin('recent_items as ri', 'ri.project_id', 'p.id')
    .where('ri.user_id', '=', ctx.user_id)
    .orderBy('ri.viewed_at', 'desc')
    .orderBy('p.id')
    .limit(10)
    .execute()
  const projects = await projectRows(tx, ctx, true)
    .innerJoin('favorites as pf', 'pf.project_id', 'p.id')
    .where('pf.user_id', '=', ctx.user_id)
    .orderBy('pf.created_at', 'desc')
    .orderBy('p.id')
    .limit(100)
    .execute()
  const favorites = await tx
    .selectFrom('issues as i')
    .innerJoin('favorites as f', 'f.issue_id', 'i.id')
    .select(['i.id', 'i.key', 'i.summary'])
    .where('f.user_id', '=', ctx.user_id)
    .where(issueVisible(ctx))
    .orderBy('f.created_at', 'desc')
    .orderBy('i.id')
    .limit(100)
    .execute()
  const boardStars = await tx
    .selectFrom('favorites as f')
    .innerJoin('boards as b', 'b.id', 'f.board_id')
    .innerJoin('projects as p', 'p.id', 'b.home_project_id')
    .where(boardFilterVisible(ctx))
    .select(['b.id', 'b.name', 'p.key as project_key'])
    .where('f.user_id', '=', ctx.user_id)
    .where(projectVisible(ctx, 'p', true))
    .orderBy('f.created_at', 'desc')
    .orderBy('b.id')
    .limit(100)
    .execute()
  const filterStars = await tx
    .selectFrom('favorites as f')
    .innerJoin('filters as saved', 'saved.id', 'f.filter_id')
    .select(['saved.id', 'saved.name'])
    .where('f.user_id', '=', ctx.user_id)
    .where(filterVisible(ctx, 'saved'))
    .orderBy('f.created_at', 'desc')
    .orderBy('saved.id')
    .limit(100)
    .execute()

  const cards = tx.selectFrom('issues as i').select(['i.id', 'i.key', 'i.summary']).where(issueVisible(ctx))
  const history = await cards
    .innerJoin('recent_items as ri', 'ri.issue_id', 'i.id')
    .where('ri.user_id', '=', ctx.user_id)
    .orderBy('ri.viewed_at', 'desc')
    .orderBy('i.id')
    .limit(10)
    .execute()
  const recommendations = await cards
    .where('i.updated_at', '>=', sql<Date>`now() - interval '30 days'`)
    .orderBy('i.updated_at', 'desc')
    .orderBy('i.id')
    .limit(5)
    .execute()
  // Aggregate only *visible* comments. An internal reply must not push a
  // thread to the top of the feed for somebody who cannot read the reply.
  const discussions = await cards
    .innerJoin('comments as c', 'c.issue_id', 'i.id')
    .select(sql<Date>`max(c.created_at)`.as('at'))
    .where('c.deleted_at', 'is', null)
    .where(commentVisible(ctx))
    .groupBy('i.id')
    .orderBy('at', 'desc')
    .orderBy('i.id')
    .limit(5)
    .execute()
  const projectLinks = await projectCards(tx, ctx, [...recent, ...projects])
  return {
    issues,
    recent_projects: projectLinks.slice(0, recent.length),
    recent_issues: history,
    recommendations,
    discussions: discussions.map(({ at, ...item }) => ({ ...item, commented_at: at.toISOString() })),
    favorites: {
      projects: projectLinks.slice(recent.length),
      issues: favorites,
      boards: boardStars,
      filters: filterStars,
    },
  }
}
