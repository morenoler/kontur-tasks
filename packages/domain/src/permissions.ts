import type {} from '../../db/src/m1-schema.js'
import type {} from '../../db/src/access-schema.js'
import { sql, type RawBuilder } from 'kysely'
import type { ProjectRole } from '../../contracts/src/types.js'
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
  'comment.shared',
  'file.add',
  'worklog.own',
  'board.rank',
]
const grants: Record<ProjectRole, readonly string[]> = {
  viewer: ['project.view'],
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
    'board.manage',
    'sprint.manage',
    'release.manage',
    'automation.manage',
  ],
  // Agent is a service-project role. No service projects are available in M1.
  agent: [],
}

export function permissionsFor(role: ProjectRole, archived = false): string[] {
  return (grants[role] ?? []).filter((action) => !archived || action === 'project.view')
}

export function can(role: ProjectRole, action: string, archived = false): boolean {
  return permissionsFor(role, archived).includes(action)
}

// SQL identifiers are quoted by Kysely. Callers pass only aliases from their own queries.
export function activeProjectMember(alias: string) {
  const grant = sql.id(alias)
  return sql<boolean>`(
    ${grant}.state = 'ACTIVE' AND EXISTS (
      SELECT 1 FROM public.memberships acl_m
      JOIN public.users acl_u ON acl_u.id = acl_m.user_id AND acl_u.state = 'ACTIVE'
      JOIN public.tenants acl_t ON acl_t.id = acl_m.tenant_id AND acl_t.state = 'ACTIVE'
      WHERE acl_m.tenant_id = ${grant}.tenant_id AND acl_m.user_id = ${grant}.user_id
        AND acl_m.state = 'ACTIVE'
        AND ((acl_m.role = 'guest' AND ${grant}.role = 'guest')
          OR (acl_m.role IN ('owner','admin','member') AND ${grant}.role IN ('project_admin','member','viewer')))
    )
  )`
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
      SELECT 1 FROM public.project_members acl_pm
      WHERE acl_pm.tenant_id = ${project}.tenant_id AND acl_pm.project_id = ${project}.id
        AND acl_pm.user_id = ${subject} AND ${activeProjectMember('acl_pm')}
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
      SELECT 1 FROM public.boards acl_board
      JOIN public.board_column_statuses acl_mapping ON acl_mapping.tenant_id = acl_board.tenant_id
        AND acl_mapping.board_id = acl_board.id
      WHERE acl_board.tenant_id = acl_catalog.tenant_id AND acl_board.project_id = acl_catalog.id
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
export function levelVisible(level: RawBuilder<unknown>, subject: RawBuilder<unknown>) {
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
      OR EXISTS (
        SELECT FROM public.project_members acl_role
        WHERE acl_role.tenant_id = acl_level.tenant_id AND acl_role.project_id = acl_level.project_id
          AND acl_role.user_id = ${subject} AND acl_role.role = acl_lm.role AND acl_role.state = 'ACTIVE'
      )
    )
  ))`
}

export function issueVisible(
  ctx: Principal,
  alias = 'i',
  activeOnly = true,
  subject = sql`${ctx.user_id}::uuid`,
) {
  const issue = sql.id(alias)
  return sql<boolean>`(
    ${issue}.tenant_id = ${ctx.tenant_id}::uuid AND ${issue}.deleted_at IS NULL
    AND ${levelVisible(sql`${issue}.security_level_id`, subject)}
    ${activeOnly ? sql`AND ${issue}.archived_at IS NULL` : sql``}
    AND EXISTS (
      SELECT 1 FROM public.projects acl_project
      WHERE acl_project.id = ${issue}.project_id AND ${projectVisible(ctx, 'acl_project', activeOnly, subject)}
    )
    AND (
      ${issue}.parent_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM public.issue_types acl_type
        WHERE acl_type.id = ${issue}.type_id AND acl_type.tenant_id = ${issue}.tenant_id AND acl_type.level = -1
      )
      OR EXISTS (
        SELECT 1 FROM public.issues acl_parent
        WHERE acl_parent.id = ${issue}.parent_id AND acl_parent.tenant_id = ${issue}.tenant_id
          AND acl_parent.project_id = ${issue}.project_id
          AND acl_parent.deleted_at IS NULL AND ${levelVisible(sql`acl_parent.security_level_id`, subject)}
          ${activeOnly ? sql`AND acl_parent.archived_at IS NULL` : sql``}
      )
    )
  )`
}

type Access = { id: string; role: ProjectRole; version: string; archived_at: Date | null }

function authorize<T extends Access>(row: T | undefined, action: string): T & { permissions: string[] } {
  if (!row) throw new Problem('NOT_FOUND')
  if (!can(row.role, action)) throw new Problem('FORBIDDEN')
  if (row.archived_at && action !== 'project.view') throw new Problem('CONFLICT')
  return { ...row, permissions: permissionsFor(row.role, !!row.archived_at) }
}

export async function requireProject(tx: Tx, ctx: Principal, id: string, action = 'project.view') {
  const row = await tx
    .selectFrom('projects as p')
    .innerJoin('project_members as pm', 'pm.project_id', 'p.id')
    .select(['p.id', 'p.version', 'p.archived_at', 'pm.role'])
    .where('p.id', '=', id)
    .where('pm.user_id', '=', ctx.user_id)
    .where(projectVisible(ctx))
    .executeTakeFirst()
  return authorize(row, action)
}

export async function requireIssue(tx: Tx, ctx: Principal, id: string, action = 'project.view') {
  const row = await tx
    .selectFrom('issues as i')
    .innerJoin('projects as p', 'p.id', 'i.project_id')
    .innerJoin('project_members as pm', 'pm.project_id', 'p.id')
    .select([
      'i.id',
      'i.project_id',
      'i.version',
      'pm.role',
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
    .innerJoin('project_members as target', 'target.project_id', 'p.id')
    .select('target.role')
    .where('p.id', '=', projectId)
    .where('target.user_id', '=', userId)
    .where(projectVisible(ctx, 'p', true))
    .where(activeProjectMember('target'))
    .where(levelVisible(sql`${levelId ?? null}::uuid`, sql`target.user_id`))
    .executeTakeFirst()
  return !!row && can(row.role, 'issue.assignable')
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
