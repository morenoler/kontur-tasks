import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ProfileField } from '../../db/src/service-schema.js'
import type { BrandRoute, ProfileRolePolicy, ProfileRoleInput } from '../../contracts/src/service-brands.js'
import type { Context } from './context.js'
import { lockAccess } from './access.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { checkVersion, Problem } from './errors.js'
import { requireServiceAdmin } from './service-access.js'
import { firstBrandRoute } from './service-brand-match.js'

const fields: ProfileField[] = ['organizations', 'products', 'terms', 'requests', 'notes']
const roles = ['agent', 'project_admin'] as const
type Role = (typeof roles)[number]
type Flag = ProfileRoleInput['data'][number]['grants'][number]

export async function brandAdmin(tx: Tx, actor: Context, id: string) {
  const row = await tx
    .selectFrom('service_brands')
    .select(['id', 'project_id', 'profile_role_version'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireServiceAdmin(tx, actor, row.project_id)
  return row
}
export async function brandRoute(tx: Tx, actor: Context, id: string, service: string): Promise<BrandRoute> {
  const brand = await brandAdmin(tx, actor, id)
  const route = firstBrandRoute(sql`${actor.tenant_id}::uuid`, sql`${brand.id}::uuid`, sql`${service}::text`)
  const { rows } = await sql<BrandRoute>`select chosen.project_id,chosen.fallback,q.id as queue_id
  from (${route}) chosen join public.service_queues q on q.project_id=chosen.project_id
    and q.tenant_id=${actor.tenant_id}::uuid and q.is_default and q.deleted_at is null`.execute(tx)
  if (!rows[0]) throw new Problem('NOT_FOUND')
  await requireServiceAdmin(tx, actor, rows[0].project_id)
  return rows[0]
}
function defaults(role: Role): Flag[] {
  const admin = role === 'project_admin'
  return fields.map((field) => ({ field, can_read: admin, can_write: admin && field !== 'requests' }))
}

export async function rolePolicy(tx: Tx, actor: Context, id: string): Promise<ProfileRolePolicy> {
  const brand = await brandAdmin(tx, actor, id)
  const rules = await tx
    .selectFrom('profile_field_grants')
    .select(['role', 'field', 'can_read', 'can_write'])
    .where('brand_id', '=', id)
    .where('user_id', 'is', null)
    .execute()
  return {
    version: Number(brand.profile_role_version),
    data: roles.map((role) => ({
      role,
      grants: defaults(role).map((initial) => {
        const specific = rules.find((row) => row.role === role && row.field === initial.field)
        return specific
          ? { field: specific.field, can_read: specific.can_read, can_write: specific.can_write }
          : initial
      }),
    })),
  }
}
export async function setRolePolicy(
  tx: Tx,
  actor: Context,
  id: string,
  body: ProfileRoleInput,
  version?: number,
) {
  await lockAccess(tx, actor)
  const brand = await brandAdmin(tx, actor, id)
  checkVersion(brand.profile_role_version, version)
  const tenant_id = actor.tenant_id
  await tx
    .deleteFrom('profile_field_grants')
    .where('brand_id', '=', id)
    .where('user_id', 'is', null)
    .execute()
  await tx
    .insertInto('profile_field_grants')
    .values(
      body.data.flatMap(({ role, grants }) =>
        grants.map((grant) => ({
          ...grant,
          tenant_id,
          brand_id: brand.id,
          user_id: null,
          role,
        })),
      ),
    )
    .execute()
  const updated = await tx
    .updateTable('service_brands')
    .set({
      profile_role_version: sql<string>`profile_role_version+1`,
      version: sql<string>`version+1`,
      updated_at: sql<Date>`clock_timestamp()`,
    })
    .where('id', '=', id)
    .returning('profile_role_version')
    .executeTakeFirstOrThrow()
  const action = 'profile_role.updated'
  await audit(tx, actor, {
    target_type: 'service_brand',
    target_id: brand.id,
    action,
    changes: { version: Number(updated.profile_role_version) },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'profile_role',
    aggregate_id: brand.id,
    aggregate_version: updated.profile_role_version,
    event_type: action,
    correlation_id: actor.trace_id,
  })
  return rolePolicy(tx, actor, id)
}

export async function profileFields(tx: Tx, actor: Context, brandId: string, role: Role): Promise<Flag[]> {
  const rows = await tx
    .selectFrom('profile_field_grants')
    .select(['user_id', 'field', 'can_read', 'can_write'])
    .where('brand_id', '=', brandId)
    .where((eb) =>
      role === 'agent'
        ? eb.or([eb('role', '=', role), eb('user_id', '=', actor.user_id)])
        : eb('role', '=', role),
    )
    .execute()
  // Явная запись пользователя целиком заменяет настройку его роли для поля.
  // В частности, false/false отличается от отсутствия персональной настройки.
  return defaults(role).map((initial) => {
    const selected =
      rows.find((row) => row.field === initial.field && row.user_id === actor.user_id) ??
      rows.find((row) => row.field === initial.field && row.user_id === null)
    return selected
      ? { field: selected.field, can_read: selected.can_read, can_write: selected.can_write }
      : initial
  })
}
