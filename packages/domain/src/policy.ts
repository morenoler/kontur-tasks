import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import {
  delegatedRoles,
  policyInput,
  type PolicyInput,
  type PermissionScheme,
  type NamedSubject,
  type PolicyGrant,
  type RoleBinding,
} from '../../contracts/src/policy.js'
import type { AccessSubject } from '../../contracts/src/access.js'
import { accessEvent, lockAccess, validateSubjects } from './access.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { requireAdministrator, requireProject } from './permissions.js'

function subjectKey(subject: AccessSubject) {
  if ('role' in subject) return 'role.' + subject.role
  if ('user_id' in subject) return 'user.' + subject.user_id.toLowerCase()
  return 'group.' + subject.group_id.toLowerCase()
}

export async function validateRules(
  tx: Tx,
  items: { subject: AccessSubject }[],
  keys: string[],
  field: string,
  internal = false,
) {
  if (new Set(keys).size !== items.length) invalid(field, 'DUPLICATE')
  const subjects = new Map(items.map(({ subject }) => [subjectKey(subject), subject]))
  await validateSubjects(tx, [...subjects.values()], field, internal)
}

function named(row: { user_id: string | null; group_id: string | null }): NamedSubject {
  return row.user_id ? { user_id: row.user_id } : { group_id: row.group_id! }
}

async function head(tx: Tx, projectId: string) {
  return tx
    .selectFrom('projects as p')
    .innerJoin('permission_schemes as ps', 'ps.id', 'p.permission_scheme_id')
    .select(['ps.id', 'ps.version'])
    .where('p.id', '=', projectId)
    .executeTakeFirst()
}

export async function getPolicy(
  tx: Tx,
  ctx: Context,
  project_id: string,
  requested?: number,
): Promise<PermissionScheme> {
  await requireProject(tx, ctx, project_id, 'project.configure')
  const current = await head(tx, project_id)
  const version = requested ?? Number(current?.version ?? 1)
  if (version === 1) return { project_id, version, bindings: [], grants: [] }
  const revision =
    requested === undefined
      ? current
      : await tx
          .selectFrom('permission_schemes')
          .select(['id', 'version'])
          .where('project_id', '=', project_id)
          .where('version', '=', String(requested))
          .executeTakeFirst()
  if (!revision) throw new Problem('NOT_FOUND')
  const bindings = await tx
    .selectFrom('role_bindings')
    .select(['user_id', 'group_id', 'role'])
    .where('permission_scheme_id', '=', revision.id)
    .orderBy('position')
    .execute()
  const grants = await tx
    .selectFrom('grants')
    .select(['user_id', 'group_id', 'role', 'action', 'effect'])
    .where('permission_scheme_id', '=', revision.id)
    .orderBy('position')
    .execute()
  return {
    project_id,
    version,
    bindings: bindings.map((row): RoleBinding => ({ role: row.role, subject: named(row) })),
    grants: grants.map((row): PolicyGrant => ({
      action: row.action,
      effect: row.effect,
      subject: row.role ? { role: row.role } : named(row),
    })),
  }
}

export async function publishPolicy(
  tx: Tx,
  ctx: Context,
  project_id: string,
  version: number,
  request: PolicyInput,
): Promise<PermissionScheme> {
  const checked = policyInput.safeParse(request)
  if (!checked.success) invalid('scheme')
  await lockAccess(tx, ctx)
  await requireProject(tx, ctx, project_id, 'project.configure')
  const current = await head(tx, project_id)
  checkVersion(current?.version ?? 1, version)
  const { bindings, grants } = checked.data
  await validateRules(
    tx,
    bindings,
    bindings.map((b) => b.role + ':' + subjectKey(b.subject)),
    'bindings',
    true,
  )
  await validateRules(
    tx,
    grants,
    grants.map((g) => g.action + ':' + g.effect + ':' + subjectKey(g.subject)),
    'grants',
  )
  const tenant_id = ctx.tenant_id
  const revision = await tx
    .insertInto('permission_schemes')
    .values({ tenant_id, project_id, author_id: ctx.user_id, version: String(version + 1) })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  const base = { tenant_id, permission_scheme_id: revision.id, user_id: null, group_id: null }
  if (bindings.length) {
    await tx
      .insertInto('project_roles')
      .values(delegatedRoles.map((code) => ({ tenant_id, project_id, code })))
      .onConflict((c) => c.columns(['tenant_id', 'project_id', 'code']).doNothing())
      .execute()
    await tx
      .insertInto('role_bindings')
      .values(
        bindings.map(({ role, subject }, position) => ({
          ...base,
          project_id,
          role,
          position,
          ...subject,
        })),
      )
      .execute()
  }
  if (grants.length)
    await tx
      .insertInto('grants')
      .values(
        grants.map(({ action, effect, subject }, position) => ({
          ...base,
          action,
          effect,
          role: null,
          position,
          ...subject,
        })),
      )
      .execute()
  await tx
    .updateTable('projects')
    .set({ permission_scheme_id: revision.id, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', project_id)
    .execute()
  await requireAdministrator(tx, { projectId: project_id })
  // A deliberate handoff uses the team editor. A policy publication must leave
  // its author able to inspect the result and reverse a mistaken rule.
  const author = await tx
    .selectFrom('project_access')
    .select('denies')
    .where('project_id', '=', project_id)
    .where('user_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!author || author.denies.includes('project.configure')) throw new Problem('CONFLICT')
  await accessEvent(tx, ctx, 'permission', revision, {
    project_id,
    version: version + 1,
    bindings: bindings.length,
    grants: grants.length,
  })
  return getPolicy(tx, ctx, project_id)
}
