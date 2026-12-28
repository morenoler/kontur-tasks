import type {} from '../../db/src/m1-schema.js'
import type {} from '../../db/src/access-schema.js'
import { sql, type RawBuilder } from 'kysely'
import type { ProjectRole } from '../../contracts/src/types.js'
import { projectActions } from '../../contracts/src/policy.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'

type Principal = Pick<Context, 'tenant_id' | 'user_id'>

const member = [
  'project.view',
  'issue.create',
  'issue.edit',
  'issue.assign',
  'issue.assignable',
  'issue.transition',
  'issue.resolve',
  'issue.close',
  'issue.link',
  'issue.watch',
  'issue.vote',
  'comment.shared',
  'file.add',
  'worklog.own',
  'board.rank',
]
const grants: Record<ProjectRole, readonly string[]> = {
  viewer: ['project.view', 'issue.watch'],
  guest: ['project.view', 'comment.shared'],
  member,
  project_admin: [
    ...member,
    'project.configure',
    'issue.report_as',
    'issue.move',
    'issue.archive',
    'issue.delete',
    'issue.set_security',
    'comment.moderate',
    'file.moderate',
    'worklog.any',
    'board.manage',
    'sprint.manage',
    'release.manage',
    'automation.manage',
  ],
  // Agent is a service-project role. No service projects are available in M1.
  agent: [],
}

export type ProjectGrant = { role: ProjectRole; allows: readonly string[]; denies: readonly string[] }

/** Internal role defaults are nested. The view also retains all lower roles
 * for rules scoped to a role and for security levels. A guest is never elevated. */
export function permissionsFor(row: ProjectGrant, archived = false): string[] {
  const base = grants[row.role]
  if (archived) return ['project.view']
  return projectActions.filter(
    (action) =>
      !row.denies.includes(action) &&
      (base.includes(action) || (row.role !== 'guest' && row.allows.includes(action))),
  )
}

export function projectVisible(
  ctx: Principal,
  alias = 'p',
  activeOnly = false,
  subject = sql`${ctx.user_id}::uuid`,
) {
  const project = sql.id(alias)
  return sql<boolean>`(
    ${project}.tenant_id = ${ctx.tenant_id}::uuid
    ${activeOnly ? sql`AND ${project}.archived_at IS NULL` : sql``}
    AND EXISTS (
      SELECT 1 FROM public.project_access acl_pm
      WHERE acl_pm.tenant_id = ${project}.tenant_id AND acl_pm.project_id = ${project}.id
        AND acl_pm.user_id = ${subject}
    )
  )`
}

/** Only resolve a catalog term if a currently visible project can use it. */
export function catalogVisible(
  ctx: Principal,
  kind: 'type' | 'status' | 'priority' | 'resolution',
  alias = 'c',
) {
  const entry = sql.id(alias)
  let applicable = sql``
  if (kind === 'type') {
    applicable = sql`AND EXISTS (
      SELECT 1 FROM public.scheme_bindings acl_binding
      WHERE acl_binding.tenant_id = acl_catalog.tenant_id AND acl_binding.project_id = acl_catalog.id
        AND acl_binding.type_id = ${entry}.id AND acl_binding.active
    )`
  } else if (kind === 'status') {
    applicable = sql`AND EXISTS (
      SELECT 1 FROM public.project_statuses acl_mapping
      WHERE acl_mapping.tenant_id = acl_catalog.tenant_id AND acl_mapping.project_id = acl_catalog.id
        AND acl_mapping.status_id = ${entry}.id
    )`
  }
  return sql<boolean>`(
    ${entry}.tenant_id = ${ctx.tenant_id}::uuid AND ${entry}.active
    AND EXISTS (
      SELECT 1 FROM public.projects acl_catalog
      WHERE ${projectVisible(ctx, 'acl_catalog', true)} ${applicable}
    )
  )`
}

/** A level can only narrow an already verified project grant. This is also used
 * with a recipient column so one query can check a batch of notifications. */
export function levelVisible(
  level: RawBuilder<unknown>,
  subject: RawBuilder<unknown>,
  roles?: RawBuilder<unknown>,
) {
  const roleMatches = roles
    ? sql`acl_lm.role=ANY(${roles})`
    : sql`EXISTS (
    SELECT FROM public.project_access acl_role
    WHERE acl_role.tenant_id = acl_level.tenant_id AND acl_role.project_id = acl_level.project_id
      AND acl_role.user_id = ${subject} AND acl_lm.role=ANY(acl_role.roles)
  )`
  return sql<boolean>`(${level} IS NULL OR EXISTS (
    SELECT FROM public.security_levels acl_level
    JOIN public.security_level_members acl_lm ON acl_lm.tenant_id = acl_level.tenant_id
      AND acl_lm.level_id = acl_level.id
    WHERE acl_level.id = ${level} AND acl_level.active AND (
      acl_lm.user_id = ${subject}
      OR EXISTS (
        SELECT FROM public.groups acl_g
        JOIN public.group_members acl_gm ON acl_gm.tenant_id = acl_g.tenant_id AND acl_gm.group_id = acl_g.id
        WHERE acl_g.tenant_id = acl_lm.tenant_id AND acl_g.id = acl_lm.group_id AND acl_g.active
          AND acl_gm.user_id = ${subject}
      )
      OR ${roleMatches}
    )
  ))`
}

/** Used only after a membership has passed the project_access view.
 * Ordinary projects grant internal notes explicitly, including to administrators. */
export function internalGrant(alias: string) {
  const pa = sql.id(alias)
  return sql<boolean>`(${pa}.role<>'guest' AND 'comment.internal'=ANY(${pa}.allows)
    AND NOT ('comment.internal'=ANY(${pa}.denies)))`
}

/** The containing query also checks issueVisible. A malformed historical
 * SHARED reply to a hidden root must not expose the root, even through SSE. */
export function commentVisible(ctx: Principal, alias = 'c') {
  const c = sql.id(alias)
  return sql<boolean>`(
    (${c}.parent_id IS NULL OR EXISTS (
      SELECT FROM public.comments acl_root WHERE acl_root.tenant_id=${c}.tenant_id
        AND acl_root.issue_id=${c}.issue_id AND acl_root.id=${c}.parent_id
        AND acl_root.parent_id IS NULL
        AND (acl_root.visibility='SHARED' OR ${c}.visibility='INTERNAL')
    ))
    AND (${c}.visibility='SHARED' OR (${c}.visibility='INTERNAL' AND EXISTS (
      SELECT FROM public.issues acl_ci JOIN public.project_access acl_cp
        ON acl_cp.tenant_id=acl_ci.tenant_id AND acl_cp.project_id=acl_ci.project_id
      WHERE acl_ci.tenant_id=${c}.tenant_id AND acl_ci.id=${c}.issue_id
        AND acl_cp.user_id=${ctx.user_id}::uuid AND ${internalGrant('acl_cp')}
    )))
  )`
}

export function issueVisible(
  ctx: Principal,
  alias = 'i',
  activeOnly: boolean | 'archived-project' | 'trash' = true,
  subject = sql`${ctx.user_id}::uuid`,
) {
  const issue = sql.id(alias)
  const trash = activeOnly === 'trash'
  const activeIssue = !trash && activeOnly
  // Share a single role projection between the issue and its inherited level.
  const roles = sql`acl_pa.roles`
  return sql<boolean>`(
    ${issue}.tenant_id = ${ctx.tenant_id}::uuid AND ${issue}.deleted_at IS ${trash ? sql`NOT NULL` : sql`NULL`}
    ${trash ? sql`AND ${issue}.purged_at IS NULL` : sql``}
    ${activeIssue ? sql`AND ${issue}.archived_at IS NULL` : sql``}
    AND EXISTS (
      SELECT 1 FROM public.projects acl_project
      JOIN public.project_access acl_pa ON acl_pa.tenant_id=acl_project.tenant_id AND acl_pa.project_id=acl_project.id
      WHERE acl_project.id = ${issue}.project_id AND acl_project.tenant_id=${issue}.tenant_id
        AND acl_pa.user_id=${subject}
        ${activeOnly === true || trash ? sql`AND acl_project.archived_at IS NULL` : sql``}
        AND ${levelVisible(sql`${issue}.security_level_id`, subject, roles)}
        AND (
          NOT EXISTS (
            SELECT 1 FROM public.issue_types acl_type
            WHERE acl_type.id = ${issue}.type_id AND acl_type.tenant_id = ${issue}.tenant_id AND acl_type.level = -1
          )
          OR EXISTS (
            SELECT 1 FROM public.issues acl_parent
            WHERE acl_parent.id = ${issue}.parent_id AND acl_parent.tenant_id = ${issue}.tenant_id
              AND acl_parent.project_id = ${issue}.project_id
              ${trash ? sql`AND acl_parent.purged_at IS NULL` : sql`AND acl_parent.deleted_at IS NULL`} AND ${levelVisible(sql`acl_parent.security_level_id`, subject, roles)}
              ${activeIssue ? sql`AND acl_parent.archived_at IS NULL` : sql``}
          )
      )
    )
  )`
}

type Access = ProjectGrant & { id: string; version: string; archived_at: Date | null }

function authorize<T extends Access>(row: T | undefined, action: string): T & { permissions: string[] } {
  if (!row) throw new Problem('NOT_FOUND')
  if (!permissionsFor(row).includes(action)) throw new Problem('FORBIDDEN')
  if (row.archived_at && action !== 'project.view') throw new Problem('CONFLICT')
  return { ...row, permissions: permissionsFor(row, !!row.archived_at) }
}

export async function requireProject(tx: Tx, ctx: Principal, id: string, action = 'project.view') {
  const row = await tx
    .selectFrom('projects as p')
    .innerJoin('project_access as pm', 'pm.project_id', 'p.id')
    .select(['p.id', 'p.version', 'p.archived_at', 'pm.role', 'pm.allows', 'pm.denies', 'pm.roles'])
    .where('p.id', '=', id)
    .where('pm.user_id', '=', ctx.user_id)
    .where('p.tenant_id', '=', ctx.tenant_id)
    .executeTakeFirst()
  return authorize(row, action)
}

export async function requireIssue(tx: Tx, ctx: Principal, id: string, action = 'project.view') {
  const row = await tx
    .selectFrom('issues as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .innerJoin('project_access as pm', 'pm.project_id', 'p.id')
    .select([
      'i.id',
      'i.project_id',
      'i.type_id',
      'i.version',
      'pm.role',
      'pm.allows',
      'pm.denies',
      'pm.roles',
      sql<Date | null>`coalesce(i.archived_at, p.archived_at)`.as('archived_at'),
    ])
    .where('i.id', '=', id)
    .where('pm.user_id', '=', ctx.user_id)
    .where(issueVisible(ctx, 'i', false))
    .executeTakeFirst()
  return authorize(row, action)
}

export async function canAssign(
  tx: Tx,
  ctx: Principal,
  projectId: string,
  userId: string,
  levelId?: string | null,
): Promise<boolean> {
  const row = await tx
    .selectFrom('projects as p')
    .innerJoin('project_access as target', 'target.project_id', 'p.id')
    .select(['target.role', 'target.allows', 'target.denies'])
    .where('p.id', '=', projectId)
    .where('target.user_id', '=', userId)
    .where(projectVisible(ctx, 'p', true))
    .where(levelVisible(sql`${levelId ?? null}::uuid`, sql`target.user_id`, sql`target.roles`))
    .executeTakeFirst()
  return !!row && permissionsFor(row).includes('issue.assignable')
}

/** Preserve a direct administrator independently of revocable group assignments. */
export async function requireAdministrator(
  tx: Tx,
  scope: { projectId: string } | { groupId: string } | { userId: string },
) {
  let projects = tx.selectFrom('projects as p').select('p.id')
  if ('projectId' in scope) projects = projects.where('p.id', '=', scope.projectId)
  else if ('userId' in scope)
    projects = projects.where(sql<boolean>`exists (
    select from public.project_members pm where pm.tenant_id=p.tenant_id and pm.project_id=p.id
    and pm.user_id=${scope.userId}::uuid and pm.role='project_admin' and pm.state='ACTIVE'
  )`)
  else
    projects = projects.where(sql<boolean>`exists (
    select from public.grants g where g.tenant_id=p.tenant_id and g.permission_scheme_id=p.permission_scheme_id
    and g.group_id=${scope.groupId}::uuid and g.action in ('project.view','project.configure') and g.effect='DENY'
  )`)
  const stranded = await projects
    .where(
      sql<boolean>`not exists (
    select from public.project_access pa where pa.tenant_id=p.tenant_id and pa.project_id=p.id
      and pa.direct_role='project_admin' and not ('project.configure'=ANY(pa.denies))
  )`,
    )
    .executeTakeFirst()
  if (stranded) throw new Problem('CONFLICT')
}

export async function effectivePermissions(
  tx: Tx,
  ctx: Context,
  input: { project_id: string; issue_id?: string; user_id?: string },
): Promise<{ permissions: string[] }> {
  const { project_id, issue_id, user_id = ctx.user_id } = input
  const caller = await requireProject(tx, ctx, project_id)
  if (user_id !== ctx.user_id && !caller.permissions.includes('project.configure'))
    throw new Problem('FORBIDDEN')
  if (issue_id) {
    const issue = await requireIssue(tx, ctx, issue_id)
    if (issue.project_id !== project_id) throw new Problem('NOT_FOUND')
    if (user_id === ctx.user_id) return { permissions: issue.permissions }
  } else if (user_id === ctx.user_id) return { permissions: caller.permissions }
  const subject = { tenant_id: ctx.tenant_id, user_id }
  try {
    const grant = issue_id
      ? await requireIssue(tx, subject, issue_id)
      : await requireProject(tx, subject, project_id)
    return { permissions: grant.permissions }
  } catch (error) {
    if (error instanceof Problem && error.code === 'NOT_FOUND') return { permissions: [] }
    throw error
  }
}
