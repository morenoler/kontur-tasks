import type {} from '../../db/src/field-schema.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { FieldContext, FieldDefinition, FieldPatch, NewField } from '../../contracts/src/fields.js'
import type { PageQuery } from '../../contracts/src/access.js'
import { requireManager, type Context } from './context.js'
import { accessEvent, lockAccess, validateUsers } from './access.js'
import { paging } from './members.js'
import { requireProject } from './permissions.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { normalizedValue } from './field-values.js'

export async function manageFields(tx: Tx, ctx: Context, project: string | null) {
  if (project) await requireProject(tx, ctx, project, 'project.configure')
  else requireManager(ctx)
}

function definitions(tx: Tx, project: string | null) {
  return tx
    .selectFrom('custom_fields as f')
    .select([
      'f.id',
      'f.name',
      'f.project_id',
      'f.active',
      'f.kind',
      'f.read_roles',
      'f.write_roles',
      sql<number>`f.version::float8`.as('version'),
      sql<FieldDefinition['options']>`coalesce((select jsonb_agg(jsonb_build_object(
        'id',o.id,'name',o.name,'active',o.active) order by o.position,o.id)
        from public.field_options o where o.tenant_id=f.tenant_id and o.field_id=f.id and f.kind in ('SINGLE_SELECT','MULTI_SELECT')),'[]'::jsonb)`.as(
        'options',
      ),
      sql<FieldContext[]>`(select jsonb_agg(jsonb_build_object('project_id',c.project_id,'type_id',c.type_id,
        'default_value',c.default_value,'screens',(select jsonb_agg(jsonb_build_object(
          'operation',s.operation,'position',s.position,'required',s.required) order by s.operation)
          from public.screen_fields s where s.tenant_id=f.tenant_id and s.context_id=c.id))
          order by c.project_id nulls first,c.type_id nulls first,c.id)
        from public.field_contexts c where c.tenant_id=f.tenant_id and c.field_id=f.id)`.as('contexts'),
    ])
    .where('f.project_id', project ? '=' : 'is', project)
}
export async function listFields(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string | null,
  query: PageQuery,
) {
  await manageFields(tx, ctx, project)
  const page = paging(ctx, secret, 'fields/' + project, query)
  const last = page.position<{ name: string; id: string }>()
  let rows = definitions(tx, project)
  if (last) rows = rows.where(sql<boolean>`(f.name,f.id)>(${last.name},${last.id}::uuid)`)
  return page.finish(
    await rows
      .orderBy('f.name')
      .orderBy('f.id')
      .limit(page.size + 1)
      .execute(),
    ({ name, id }) => ({ name, id }),
  )
}
export async function getDefinition(tx: Tx, project: string | null, id: string): Promise<FieldDefinition> {
  const field = await definitions(tx, project).where('f.id', '=', id).executeTakeFirst()
  if (!field) throw new Problem('NOT_FOUND')
  return field
}
function ambiguous(a: FieldContext, b: FieldContext) {
  const rank = (c: FieldContext) => Number(!!c.type_id) + Number(!!c.project_id)
  return (
    rank(a) === rank(b) &&
    (!a.type_id || !b.type_id || a.type_id === b.type_id) &&
    (!a.project_id || !b.project_id || a.project_id === b.project_id)
  )
}
const unique = (a: unknown[]) => new Set(a).size === a.length
async function validateDefinition(tx: Tx, ctx: Context, d: FieldDefinition) {
  if (!unique(d.read_roles) || !unique(d.write_roles) || d.write_roles.some((r) => !d.read_roles.includes(r)))
    invalid('write_roles', 'INVALID_ROLE')
  const select = d.kind === 'SINGLE_SELECT' || d.kind === 'MULTI_SELECT'
  if (
    select !== !!d.options.length ||
    !unique(d.options.map((o) => o.name.toLowerCase())) ||
    !unique(d.options.map((o) => o.id))
  )
    invalid('options')
  const types = new Set<string>()
  const users = new Set<string>()
  const projects = new Set<string>()
  for (const [index, c] of d.contexts.entries()) {
    if (d.contexts.slice(0, index).some((other) => ambiguous(c, other))) invalid('contexts', 'AMBIGUOUS')
    if (c.project_id) {
      if (d.project_id) invalid('contexts', 'LOCAL_SCOPE')
      projects.add(c.project_id)
    }
    if (c.type_id) types.add(c.type_id)
    if (!unique(c.screens.map((s) => s.operation))) invalid('screens', 'DUPLICATE')
    const v = normalizedValue(d.kind, c.default_value, d.options)
    if (v === undefined) invalid('default_value')
    c.default_value = v
    if (d.kind === 'USER' && typeof v === 'string') {
      users.add(v)
      const scope = d.project_id ?? c.project_id
      if (
        !scope ||
        !(await tx
          .selectFrom('project_access')
          .select('user_id')
          .where('project_id', '=', scope)
          .where('user_id', '=', v)
          .executeTakeFirst())
      )
        invalid('default_value', 'UNAVAILABLE')
    }
    if (
      c.screens.some(
        (s) =>
          s.required &&
          s.operation !== 'VIEW' &&
          !d.write_roles.length &&
          (s.operation !== 'CREATE' || v === null),
      )
    )
      invalid('screens', 'MISSING_SOURCE')
  }
  for (const id of projects) await requireProject(tx, ctx, id, 'project.configure')
  if (types.size) {
    const known = await tx
      .selectFrom('issue_types')
      .select('id')
      .where('id', 'in', [...types])
      .where('active', '=', true)
      .execute()
    if (known.length !== types.size) invalid('contexts', 'INVALID_TYPE')
  }
  await validateUsers(tx, [...users], 'default_value', false)
  if (d.version > 1) {
    const lost = await sql`select from public.issue_field_values v join public.issues i on i.id=v.issue_id
      where v.field_id=${d.id}::uuid and not exists(select from jsonb_to_recordset(${JSON.stringify(d.contexts)}::jsonb)
       c(project_id uuid,type_id uuid) where (c.project_id is null or c.project_id=i.project_id)
       and (c.type_id is null or c.type_id=i.type_id)) limit 1`.execute(tx)
    if (lost.rows.length) invalid('contexts', 'IN_USE')
  }
}

export async function storeDefinition(
  tx: Tx,
  ctx: Context,
  d: FieldDefinition,
  prior?: FieldDefinition,
  provisioning = false,
) {
  await validateDefinition(tx, ctx, d)
  const tenant_id = ctx.tenant_id
  const { id, options, contexts, version, ...columns } = d
  const tick = { updated_at: sql<Date>`clock_timestamp()` }
  if (prior) {
    await tx
      .updateTable('custom_fields')
      .set({ ...columns, ...tick, version: String(version) })
      .where('id', '=', id)
      .execute()
    await tx.deleteFrom('field_contexts').where('field_id', '=', id).execute()
  } else
    await tx
      .insertInto('custom_fields')
      .values({ ...columns, id, tenant_id })
      .execute()
  const contextRows = contexts.map((c) => ({
    id: randomUUID(),
    tenant_id,
    field_id: id,
    project_id: c.project_id,
    type_id: c.type_id,
    default_value: c.default_value === null ? null : JSON.stringify(c.default_value),
  }))
  await tx.insertInto('field_contexts').values(contextRows).execute()
  await tx
    .insertInto('screen_fields')
    .values(
      contexts.flatMap((c, i) => c.screens.map((s) => ({ ...s, tenant_id, context_id: contextRows[i]!.id }))),
    )
    .execute()
  if (prior?.options.length && !options.length)
    await tx
      .updateTable('field_options')
      .set({ active: false, ...tick, version: sql`version+1` })
      .where('field_id', '=', id)
      .execute()
  if (options.length) {
    await tx
      .insertInto('field_options')
      .values(options.map((o, position) => ({ ...o, position, tenant_id, field_id: id })))
      .onConflict((c) =>
        c
          .column('id')
          .doUpdateSet({
            name: sql`excluded.name`,
            active: sql`excluded.active`,
            position: sql`excluded.position`,
            version: sql`field_options.version+1`,
            ...tick,
          })
          .whereRef('field_options.field_id', '=', 'excluded.field_id'),
      )
      .execute()
  }
  // New projects emit a single project.created event. Their membership trigger already changed the access revision.
  if (!provisioning)
    await accessEvent(
      tx,
      ctx,
      'field',
      { id, version: String(version) },
      { project_id: d.project_id, kind: d.kind, active: d.active },
    )
  return getDefinition(tx, d.project_id, id)
}

export async function createField(tx: Tx, ctx: Context, project_id: string | null, input: NewField) {
  await lockAccess(tx, ctx)
  await manageFields(tx, ctx, project_id)
  const options = input.options.map((o) => ({ name: o.name, active: o.active, id: randomUUID() }))
  if (input.options.some((o) => o.id)) invalid('options', 'UNEXPECTED_ID')
  return storeDefinition(tx, ctx, {
    ...input,
    id: randomUUID(),
    project_id,
    version: 1,
    active: true,
    options,
  })
}

export async function editField(
  tx: Tx,
  ctx: Context,
  project: string | null,
  id: string,
  version: number,
  patch: FieldPatch,
) {
  await lockAccess(tx, ctx)
  await manageFields(tx, ctx, project)
  const prior = await getDefinition(tx, project, id)
  checkVersion(prior.version, version)
  const options = (patch.options ?? prior.options).map((o) => {
    if (o.id && !prior.options.some((old) => old.id === o.id)) invalid('options', 'UNKNOWN_OPTION')
    return { ...o, id: o.id ?? randomUUID() }
  })
  if (prior.options.some((o) => !options.some((n) => n.id === o.id))) invalid('options', 'DEACTIVATE_INSTEAD')
  return storeDefinition(tx, ctx, { ...prior, ...patch, version: version + 1, options }, prior)
}
