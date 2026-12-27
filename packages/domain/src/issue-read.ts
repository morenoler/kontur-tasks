import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import type { Home, Issue, IssueDetail, IssueRef } from '../../contracts/src/types.js'
import { issueVisible, permissionsFor } from './permissions.js'
import { projectRows, projectDTO } from './projects.js'
import { Problem } from './errors.js'

/** One indexed query per page. Never resolve a reference before checking its current visibility. */
export function issueRows(tx: Tx, ctx: Context, activeOnly = true) {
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
    .innerJoin('project_members as pm', 'pm.project_id', 'p.id')
    .innerJoin('users as creator', 'creator.id', 'i.creator_id')
    .innerJoin('users as reporter', 'reporter.id', 'i.reporter_id')
    .leftJoin('resolutions as res', 'res.id', 'i.resolution_id')
    .where('pm.user_id', '=', ctx.user_id)
    .select([
      'i.description',
      'i.start_date',
      'i.created_at',
      'i.resolution_id',
      'i.resolved_at',
      'i.reporter_id',
      'i.creator_id',
      'i.remaining_seconds',
      'i.original_seconds',
      'creator.name as creator_name',
      'reporter.name as reporter_name',
      'pm.role',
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
      sql<boolean>`exists(select 1 from public.favorites f where f.tenant_id=i.tenant_id and f.issue_id=i.id and f.user_id=${ctx.user_id}::uuid)`.as(
        'favorite',
      ),
    ])
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const {
    role,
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
    .where(issueVisible(ctx, 'child', !project_archived))
    .orderBy('child.created_at')
    .orderBy('child.id')
    .execute()
  return {
    ...data,
    created_at: created_at.toISOString(),
    resolved_at: resolved_at?.toISOString() ?? null,
    original_seconds: original_seconds === null ? null : Number(original_seconds),
    remaining_seconds: remaining_seconds === null ? null : Number(remaining_seconds),
    permissions: permissionsFor(role, !!(archived_at || project_archived)),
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
  return {
    issues,
    recent_projects: recent.map(projectDTO),
    favorites: { projects: projects.map(projectDTO), issues: favorites },
  }
}
