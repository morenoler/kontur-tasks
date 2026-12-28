import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/service-schema.js'
import type {
  NewPortal,
  PortalEdit,
  ServicePortal,
  ServiceTypeInput,
  ServiceType,
} from '../../contracts/src/service.js'
import { sql } from 'kysely'
import { activeContext, type Context } from './context.js'
import { Problem, invalid, checkVersion } from './errors.js'
import { requireFeature } from './features.js'
import { requireServiceAgent, requireServiceAdmin } from './service-access.js'
import { createForm, writeForm } from './forms.js'
import { ensureCompatible } from './form-questions.js'
import { lockAccess } from './access.js'
import { audit } from './audit.js'
import { requireProject } from './permissions.js'

const next = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
export async function portalOwner(tx: Tx, actor: Context, id: string, admin: boolean) {
  const row = await tx
    .selectFrom('portals as p')
    .innerJoin('service_brands as b', 'b.id', 'p.brand_id')
    .select([
      'p.id',
      'p.slug',
      'p.name',
      'p.brand_id',
      'p.enabled',
      'p.version',
      'b.project_id',
      'b.theme',
      'b.locale',
      'b.team_ids',
      'b.channels',
      'b.assistant',
    ])
    .where('p.id', '=', id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await (admin ? requireServiceAdmin : requireServiceAgent)(tx, actor, row.project_id)
  return row
}
export async function manageType(tx: Tx, actor: Context, id: string) {
  const row = await tx.selectFrom('request_types').selectAll().where('id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await portalOwner(tx, actor, row.portal_id, true)
  await requireServiceAdmin(tx, actor, row.project_id)
  return row
}

async function routesFor(tx: Tx, brand: string) {
  return tx
    .selectFrom('brand_routes')
    .select(['project_id', 'service_name'])
    .where('brand_id', '=', brand)
    .orderBy('position')
    .execute()
}
export async function servicePortal(tx: Tx, actor: Context, id: string): Promise<ServicePortal> {
  const p = await portalOwner(tx, actor, id, false)
  const rows = await tx
    .selectFrom('request_types as rt')
    .innerJoin('forms as f', 'f.id', 'rt.form_id')
    .innerJoin('project_access as pa', 'pa.project_id', 'rt.project_id')
    .select([
      'rt.id',
      'rt.version',
      'rt.type_id',
      'rt.project_id',
      'rt.name',
      'rt.enabled',
      'rt.form_id',
      'rt.form_revision_id',
      'rt.status_map',
      'f.current_revision_id',
    ])
    .where('rt.portal_id', '=', id)
    .where('pa.user_id', '=', actor.user_id)
    .where('pa.role', 'in', ['agent', 'project_admin'])
    .orderBy('rt.name')
    .orderBy('rt.id')
    .execute()
  const services = rows.map(({ current_revision_id, version, ...row }) => ({
    ...row,
    version: Number(version),
    stale: row.form_revision_id !== current_revision_id,
  }))
  const admin = await requireProject(tx, actor, p.project_id)
  const manage = admin.role === 'project_admin' && admin.permissions.includes('project.configure')
  const routes = manage ? await routesFor(tx, p.brand_id) : []
  return {
    ...p,
    assistant: manage ? p.assistant : '',
    team_ids: manage ? p.team_ids : [],
    version: Number(p.version),
    routes,
    services,
  }
}
export async function servicePortals(tx: Tx, actor: Context, project: string) {
  await requireServiceAgent(tx, actor, project)
  const access = await requireProject(tx, actor, project)
  const ids = await tx
    .selectFrom('portals as p')
    .innerJoin('service_brands as b', 'b.id', 'p.brand_id')
    .where('b.project_id', '=', project)
    .select('p.id')
    .orderBy('p.name')
    .orderBy('p.id')
    .execute()
  const data: ServicePortal[] = []
  for (const row of ids) data.push(await servicePortal(tx, actor, row.id))
  return {
    data,
    can_manage: access.role === 'project_admin' && access.permissions.includes('project.configure'),
  }
}
async function configure(tx: Tx, ctx: Context, brand_id: string, project_id: string, body: PortalEdit) {
  const routes = body.routes.slice()
  const fallback = routes.findIndex((r) => r.service_name === null)
  if (fallback < 0) routes.push({ project_id, service_name: null })
  else if (fallback !== routes.length - 1 || routes[fallback]!.project_id !== project_id)
    invalid('routes', 'FALLBACK_LAST')
  for (const project of new Set(routes.map((r) => r.project_id))) await requireServiceAdmin(tx, ctx, project)
  if (body.team_ids.length) {
    await requireFeature(tx, ctx, 'GOALS')
    const teams = await tx.selectFrom('teams').select('id').where('id', 'in', body.team_ids).execute()
    if (teams.length !== body.team_ids.length) invalid('team_ids')
  }
  await tx.deleteFrom('brand_routes').where('brand_id', '=', brand_id).execute()
  await tx
    .insertInto('brand_routes')
    .values(routes.map((r, position) => ({ ...r, position, tenant_id: ctx.tenant_id, brand_id })))
    .execute()
}
async function projectStates(tx: Tx, project_id: string) {
  return tx
    .selectFrom('project_statuses as ps')
    .innerJoin('statuses as s', 's.id', 'ps.status_id')
    .select(['s.id', 's.name', 's.name_en'])
    .where('ps.project_id', '=', project_id)
    .where(sql<boolean>`s.code !~ '^(INCIDENT|PROBLEM|CHANGE)_'`)
    .where('s.active', '=', true)
    .execute()
}

export async function publishRequestType(
  tx: Tx,
  ctx: Context,
  portal_id: string,
  input: ServiceTypeInput,
  before?: { id: string; version: number },
): Promise<ServiceType> {
  await requireFeature(tx, ctx, 'FORMS')
  await lockAccess(tx, ctx)
  const portal = await portalOwner(tx, ctx, portal_id, true)
  await requireServiceAdmin(tx, ctx, input.project_id)
  if (before) {
    const previous = await manageType(tx, ctx, before.id)
    if (previous.project_id !== input.project_id || previous.portal_id !== portal_id) invalid('project_id')
    checkVersion(previous.version, before.version)
  }
  const allowed = await routesFor(tx, portal.brand_id)
  if (!allowed.some((r) => r.project_id === input.project_id)) invalid('project_id')
  const revision = await tx
    .selectFrom('form_revisions as r')
    .innerJoin('forms as f', 'f.id', 'r.form_id')
    .select(['f.id', 'f.current_revision_id', 'r.schema'])
    .where('r.id', '=', input.form_revision_id)
    .where('f.project_id', '=', input.project_id)
    .forShare('f')
    .executeTakeFirst()
  if (!revision || revision.schema.mode !== 'MEMBERS') invalid('form_revision_id')
  if (revision.current_revision_id !== input.form_revision_id) throw new Problem('FORM_CHANGED')
  await ensureCompatible(tx, ctx, input.project_id, revision.schema, true)
  const states = await projectStates(tx, input.project_id)
  if (
    !states.length ||
    states.some((s) => !input.status_map[s.id]) ||
    Object.keys(input.status_map).length !== states.length
  )
    invalid('status_map')
  const data = { ...input, form_id: revision.id, type_id: revision.schema.type_id }
  const saved = before
    ? await tx
        .updateTable('request_types')
        .set({ ...data, ...next })
        .where('id', '=', before.id)
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('request_types')
        .values({ ...data, tenant_id: ctx.tenant_id, portal_id, brand_id: portal.brand_id })
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow()
  if (before)
    await sql`UPDATE public.service_requests sr SET public_status=rt.status_map->>i.status_id::text,
    version=sr.version+1,updated_at=clock_timestamp()
   FROM public.issues i,public.request_types rt
   WHERE sr.request_type_id=${saved.id}::uuid AND rt.id=sr.request_type_id AND i.id=sr.issue_id
    AND rt.status_map->>i.status_id::text<>sr.public_status`.execute(tx)
  await audit(tx, ctx, { target_type: 'request_type', target_id: saved.id, action: 'request_type.published' })
  return { ...data, id: saved.id, version: Number(saved.version), stale: false }
}

export async function createPortal(tx: Tx, ctx: Context, secret: string, body: NewPortal) {
  const { enabled, routes, project_id, slug, ...settings } = body
  await requireServiceAdmin(tx, ctx, project_id)
  await requireFeature(tx, ctx, 'FORMS')
  await lockAccess(tx, ctx)
  const tenant_id = ctx.tenant_id
  const brand = await tx
    .insertInto('service_brands')
    .values({ ...settings, project_id, slug, tenant_id })
    .onConflict((c) => c.columns(['tenant_id', 'slug']).doNothing())
    .returning('id')
    .executeTakeFirst()
  if (!brand) throw new Problem('CONFLICT')
  const p = await tx
    .insertInto('portals')
    .values({ tenant_id, brand_id: brand.id, enabled, name: body.name, slug })
    .returning('id')
    .executeTakeFirstOrThrow()
  await configure(tx, ctx, brand.id, project_id, { ...settings, enabled, routes })
  const type = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 't.id', 'b.type_id')
    .select('t.id')
    .where('b.project_id', '=', project_id)
    .where('b.active', '=', true)
    .where('t.code', '=', 'TASK')
    .executeTakeFirst()
  if (type) {
    const ru = body.locale === 'ru'
    const title = ru ? 'Обращение в поддержку' : 'Contact support'
    const form = await createForm(tx, ctx, {
      project_id,
      type_id: type.id,
      title,
      mode: 'MEMBERS',
      questions: [
        { key: 'summary', label: ru ? 'Тема' : 'Summary', target: 'summary', required: true },
        {
          key: 'description',
          label: ru ? 'Описание' : 'Description',
          target: 'description',
          required: false,
        },
      ],
    })
    const published = await writeForm(tx, ctx, secret, form.id, { action: 'publish' }, form.version)
    const statuses = await projectStates(tx, project_id)
    await publishRequestType(tx, await activeContext(tx, ctx), p.id, {
      name: title,
      project_id,
      enabled: true,
      form_revision_id: published.current_revision_id!,
      status_map: Object.fromEntries(statuses.map((s) => [s.id, ru ? s.name : s.name_en])),
    })
  }
  await audit(tx, ctx, { action: 'portal.created', target_type: 'portal', target_id: p.id })
  return servicePortal(tx, ctx, p.id)
}
export async function editPortal(tx: Tx, ctx: Context, id: string, body: PortalEdit, version: number) {
  await lockAccess(tx, ctx)
  const portal = await portalOwner(tx, ctx, id, true)
  checkVersion(portal.version, version)
  const { enabled, routes, ...settings } = body
  await configure(tx, ctx, portal.brand_id, portal.project_id, { enabled, routes, ...settings })
  await tx
    .updateTable('service_brands')
    .set({ ...settings, ...next })
    .where('id', '=', portal.brand_id)
    .execute()
  await tx
    .updateTable('portals')
    .set({ enabled, name: body.name, ...next })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, { action: 'portal.updated', target_type: 'portal', target_id: id })
  return servicePortal(tx, ctx, id)
}
