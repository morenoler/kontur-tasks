import type { Tx } from '../../db/src/index.js'
import { sql } from 'kysely'
import type { Context } from './context.js'
import { lockAccess } from './access.js'
import { portalOwner } from './service-admin.js'
import { audit } from './audit.js'
import { requireProject, issueVisible } from './permissions.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { paging } from './members.js'
import type {
  CustomerOrgEdit,
  ProfileGrants,
  CustomerProfile,
  CustomerProfileEdit,
  ProfileQuery,
} from '../../contracts/src/service.js'
import type { ProfileField } from '../../db/src/service-schema.js'
import { requireServiceAgent } from './service-access.js'
import { profileFields } from './service-brands.js'

const next = { updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` }

async function rights(tx: Tx, ctx: Context, brand_id: string) {
  const brand = await tx
    .selectFrom('service_brands')
    .select('project_id')
    .where('id', '=', brand_id)
    .executeTakeFirst()
  if (!brand) throw new Problem('NOT_FOUND')
  await requireServiceAgent(tx, ctx, brand.project_id)
  const role = await requireProject(tx, ctx, brand.project_id)
  const admin = role.role === 'project_admin' && role.permissions.includes('project.configure')
  // Отзыв project.configure не переводит администратора в агенты и не возвращает
  // персональные исключения, выданные в прежней роли.
  const grants =
    role.role === 'project_admin' && !admin
      ? []
      : await profileFields(tx, ctx, brand_id, admin ? 'project_admin' : 'agent')
  return {
    admin,
    writable: grants.filter((g) => g.can_write && g.field !== 'requests').map((g) => g.field),
    readable: new Set(grants.filter((g) => g.can_read).map((g) => g.field)),
  }
}
export async function organizationOptions(tx: Tx, ctx: Context, brandId: string) {
  const access = await rights(tx, ctx, brandId)
  if (!access.writable.includes('organizations')) throw new Problem('FORBIDDEN')
  const data = await tx
    .selectFrom('customer_orgs')
    .select(['id', 'name'])
    .where('brand_id', '=', brandId)
    .where('active', '=', true)
    .orderBy('name')
    .orderBy('id')
    .execute()
  return { data }
}
async function verifyUsers(tx: Tx, brand: string, users: string[]) {
  if (!users.length) return
  const found = await tx
    .selectFrom('customer_profiles as p')
    .innerJoin('memberships as m', 'm.user_id', 'p.user_id')
    .innerJoin('users as u', 'u.id', 'p.user_id')
    .select('p.id')
    .where('p.brand_id', '=', brand)
    .where('p.active', '=', true)
    .where('m.state', '=', 'ACTIVE')
    .where('m.role', '!=', 'guest')
    .where('u.state', '=', 'ACTIVE')
    .where('u.email_verified_at', 'is not', null)
    .where('p.user_id', 'in', users)
    .execute()
  if (found.length !== users.length) invalid('user_ids')
}
export async function organizations(tx: Tx, ctx: Context, portal_id: string) {
  const portal = await portalOwner(tx, ctx, portal_id, false)
  const access = await rights(tx, ctx, portal.brand_id)
  if (!access.readable.has('organizations')) throw new Problem('FORBIDDEN')
  const rows = await tx
    .selectFrom('customer_orgs as o')
    .select([
      'o.id',
      'o.version',
      'o.name',
      'o.active',
      sql<
        string[]
      >`ARRAY(SELECT m.user_id FROM public.customer_org_members m WHERE m.tenant_id=o.tenant_id AND m.org_id=o.id ORDER BY m.user_id)`.as(
        'user_ids',
      ),
    ])
    .where('brand_id', '=', portal.brand_id)
    .orderBy('o.name')
    .orderBy('o.id')
    .execute()
  return { data: rows.map((r) => ({ ...r, version: Number(r.version) })) }
}
export async function orgPortal(tx: Tx, ctx: Context, id: string) {
  const org = await tx
    .selectFrom('customer_orgs as o')
    .innerJoin('portals as p', 'p.brand_id', 'o.brand_id')
    .select(['o.version', 'p.id as portal_id'])
    .where('o.id', '=', id)
    .executeTakeFirst()
  if (!org) throw new Problem('NOT_FOUND')
  await portalOwner(tx, ctx, org.portal_id, true)
  return org
}
export async function saveOrg(
  tx: Tx,
  ctx: Context,
  portal_id: string,
  body: CustomerOrgEdit,
  before?: { id: string; version: number },
) {
  await lockAccess(tx, ctx)
  const { brand_id } = await portalOwner(tx, ctx, portal_id, true)
  const access = await rights(tx, ctx, brand_id)
  if (!access.writable.includes('organizations') || !access.readable.has('organizations'))
    throw new Problem('FORBIDDEN')
  await verifyUsers(tx, brand_id, body.user_ids)
  if (before) {
    const org = await orgPortal(tx, ctx, before.id)
    if (org.portal_id !== portal_id) throw new Problem('NOT_FOUND')
    checkVersion(org.version, before.version)
  }
  const tenant_id = ctx.tenant_id
  const { user_ids, ...data } = body
  const org = before
    ? await tx
        .updateTable('customer_orgs')
        .set({ ...data, ...next })
        .where('id', '=', before.id)
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('customer_orgs')
        .values({ ...data, tenant_id, brand_id })
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow()
  await tx.deleteFrom('customer_org_members').where('org_id', '=', org.id).execute()
  if (user_ids.length)
    await tx
      .insertInto('customer_org_members')
      .values(user_ids.map((user_id) => ({ tenant_id, brand_id, user_id, org_id: org.id })))
      .execute()
  await audit(tx, ctx, { action: 'customer_org.saved', target_type: 'customer_org', target_id: org.id })
  return { ...body, id: org.id, version: Number(org.version) }
}
function customerRows(tx: Tx) {
  return tx
    .selectFrom('customer_profiles as c')
    .innerJoin('users as u', 'u.id', 'c.user_id')
    .select(['c.id', 'c.active', 'c.brand_id', 'c.user_id', 'c.version', 'u.name', 'u.email'])
}
export async function getProfile(tx: Tx, ctx: Context, id: string): Promise<CustomerProfile> {
  const row = await customerRows(tx).where('c.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const { brand_id, version, ...basic } = row
  const { readable, writable } = await rights(tx, ctx, brand_id)
  const result: CustomerProfile = { ...basic, version: Number(version), writable }
  const columns = (['products', 'terms', 'notes'] as const).filter((k) => readable.has(k))
  if (columns.length)
    Object.assign(
      result,
      await tx.selectFrom('customer_profiles').where('id', '=', id).select(columns).executeTakeFirstOrThrow(),
    )
  if (readable.has('organizations'))
    result.organizations = await tx
      .selectFrom('customer_org_members as m')
      .innerJoin('customer_orgs as o', 'o.id', 'm.org_id')
      .select(['o.id', 'o.name'])
      .where('m.brand_id', '=', brand_id)
      .where('m.user_id', '=', row.user_id)
      .where('o.active', '=', true)
      .orderBy('o.name')
      .execute()
  if (readable.has('requests')) {
    const rows = await tx
      .selectFrom('service_requests as sr')
      .innerJoin('issues as i', 'i.id', 'sr.issue_id')
      .innerJoin('request_types as rt', 'rt.id', 'sr.request_type_id')
      .select([
        'sr.id',
        'sr.version',
        'i.key',
        'i.summary',
        'rt.name as service',
        'sr.public_status as status',
        'sr.closed',
        'sr.created_at',
        'sr.updated_at',
      ])
      .innerJoin('project_access as pa', 'pa.project_id', 'i.project_id')
      .where('pa.user_id', '=', ctx.user_id)
      .where('pa.role', 'in', ['agent', 'project_admin'])
      .where('sr.brand_id', '=', brand_id)
      .where('sr.requester_id', '=', row.user_id)
      .where(issueVisible(ctx, 'i', true))
      .orderBy('sr.created_at', 'desc')
      .orderBy('sr.id')
      .execute()
    result.requests = rows.map((r) => ({
      ...r,
      version: Number(r.version),
      created_at: r.created_at.toISOString(),
      updated_at: r.updated_at.toISOString(),
    }))
  }
  return result
}
export async function listProfiles(
  tx: Tx,
  ctx: Context,
  secret: string,
  portalId: string,
  input: ProfileQuery,
) {
  const portal = await portalOwner(tx, ctx, portalId, false)
  const access = await rights(tx, ctx, portal.brand_id)
  const page = paging(ctx, secret, 'profiles:' + portalId, input)
  const cursor = page.position<string>()
  const rows = await customerRows(tx)
    .where('c.brand_id', '=', portal.brand_id)
    .$if(!!input.q, (q) =>
      q.where(
        sql<boolean>`strpos(lower(u.name COLLATE pg_catalog."pg_c_utf8"),${input.q?.toLowerCase()})>0 OR strpos(u.email,${input.q?.toLowerCase()})>0`,
      ),
    )
    .$if(!!cursor, (q) => q.where('c.id', '>', cursor!))
    .orderBy('c.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    rows.map(({ brand_id: _brand, version, ...r }) => ({
      ...r,
      version: Number(version),
      writable: access.writable,
    })),
    (r) => r.id,
  )
}
export async function addProfile(tx: Tx, ctx: Context, portalId: string, user_id: string) {
  await lockAccess(tx, ctx)
  const { brand_id } = await portalOwner(tx, ctx, portalId, true)
  const found = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('m.id')
    .where('m.user_id', '=', user_id)
    .where('m.role', '!=', 'guest')
    .where('m.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .where('u.email_verified_at', 'is not', null)
    .executeTakeFirst()
  if (!found) invalid('user_id')
  const row = await tx
    .insertInto('customer_profiles')
    .values({ tenant_id: ctx.tenant_id, brand_id, user_id })
    .onConflict((c) => c.columns(['tenant_id', 'brand_id', 'user_id']).doNothing())
    .returning('id')
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  await audit(tx, ctx, { target_type: 'customer_profile', target_id: row.id, action: 'customer.created' })
  return getProfile(tx, ctx, row.id)
}
export async function authorizeProfileEdit(tx: Tx, ctx: Context, id: string, body: CustomerProfileEdit) {
  const row = await tx
    .selectFrom('customer_profiles')
    .select(['version', 'brand_id', 'user_id'])
    .where('id', '=', id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const access = await rights(tx, ctx, row.brand_id)
  for (const key of Object.keys(body)) {
    const field = key === 'org_ids' ? 'organizations' : key
    if (field === 'active' ? !access.admin : !access.writable.includes(field as ProfileField))
      throw new Problem('FORBIDDEN')
  }
  return row
}
export async function changeProfile(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  body: CustomerProfileEdit,
) {
  await lockAccess(tx, ctx)
  const row = await authorizeProfileEdit(tx, ctx, id, body)
  const { brand_id, user_id } = row
  checkVersion(row.version, version)
  const { org_ids, ...patch } = body
  if (org_ids) {
    if (org_ids.length) {
      const valid = await tx
        .selectFrom('customer_orgs')
        .select('id')
        .where('brand_id', '=', brand_id)
        .where('active', '=', true)
        .where('id', 'in', org_ids)
        .execute()
      if (valid.length !== org_ids.length) invalid('org_ids')
    }
    const deleted = await tx
      .deleteFrom('customer_org_members')
      .where('brand_id', '=', brand_id)
      .where('user_id', '=', user_id)
      .returning('org_id')
      .execute()
    if (org_ids.length)
      await tx
        .insertInto('customer_org_members')
        .values(org_ids.map((org_id) => ({ tenant_id: ctx.tenant_id, brand_id, user_id, org_id })))
        .execute()
    const touched = [...new Set([...org_ids, ...deleted.map((r) => r.org_id)])]
    if (touched.length) await tx.updateTable('customer_orgs').set(next).where('id', 'in', touched).execute()
  }
  await tx
    .updateTable('customer_profiles')
    .set({ ...patch, ...next })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, {
    action: 'customer.edited',
    target_type: 'customer_profile',
    target_id: id,
    changes: { fields: Object.keys(body) },
  })
  return getProfile(tx, ctx, id)
}
export async function profilePermissions(tx: Tx, ctx: Context, id: string, change?: ProfileGrants) {
  if (change) await lockAccess(tx, ctx)
  const { brand_id, project_id } = await portalOwner(tx, ctx, id, true)
  if (change) {
    const { user_id, grants } = change
    const target = await tx
      .selectFrom('project_access')
      .select('role')
      .where('user_id', '=', user_id)
      .where('project_id', '=', project_id)
      .executeTakeFirst()
    if (grants.length && target?.role !== 'agent') invalid('user_id')
    if (grants.some((g) => g.field === 'requests' && g.can_write)) invalid('grants')
    await tx
      .deleteFrom('profile_field_grants')
      .where('brand_id', '=', brand_id)
      .where('user_id', '=', user_id)
      .execute()
    if (grants.length)
      await tx
        .insertInto('profile_field_grants')
        .values(grants.map((g) => ({ ...g, user_id, tenant_id: ctx.tenant_id, brand_id })))
        .execute()
    await audit(tx, ctx, {
      action: 'customer.permissions',
      target_type: 'portal',
      target_id: id,
      subject_id: user_id,
    })
  }
  const rows = await tx
    .selectFrom('profile_field_grants')
    .select(['user_id', 'field', 'can_read', 'can_write'])
    .where('user_id', 'is not', null)
    .where('brand_id', '=', brand_id)
    .orderBy('user_id')
    .orderBy('field')
    .execute()
  const grouped = new Map<string, ProfileGrants['grants']>()
  for (const { user_id, ...grant } of rows) grouped.set(user_id!, [...(grouped.get(user_id!) ?? []), grant])
  return { data: [...grouped].map(([user_id, grants]) => ({ user_id, grants })) }
}
export { verifyUsers }
