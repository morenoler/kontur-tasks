import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Component, CreateComponent, EditComponent } from '../../contracts/src/components.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { lockProject } from './issues.js'
import { paging } from './members.js'
import { canAssign, requireProject } from './permissions.js'

const fields = ['id', 'version', 'project_id', 'name', 'lead_id', 'auto_assign', 'active'] as const

export async function components(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  query: { limit?: number; cursor?: string },
) {
  await requireProject(tx, ctx, id)
  const page = paging(ctx, secret, 'components/' + id, query)
  const last = page.position<{ name: string; id: string }>()
  let rows = tx.selectFrom('components').select(fields).where('project_id', '=', id)
  if (last)
    rows = rows.where(
      sql<boolean>`(name,id)>(${last.name}::text COLLATE pg_catalog."pg_c_utf8",${last.id}::uuid)`,
    )
  const result = await rows
    .orderBy('name')
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    result.map((row) => ({ ...row, version: Number(row.version) })),
    (row) => ({ name: row.name, id: row.id }),
  )
}
export async function requireComponentAdmin(tx: Tx, ctx: Context, id: string) {
  const component = await tx
    .selectFrom('components')
    .select('project_id')
    .where('id', '=', id)
    .executeTakeFirst()
  if (!component) throw new Problem('NOT_FOUND')
  await requireProject(tx, ctx, component.project_id, 'project.configure')
  return component.project_id
}
type Command = { create: CreateComponent } | { edit: EditComponent }
export async function writeComponent(
  tx: Tx,
  ctx: Context,
  id: string,
  cmd: Command,
  version?: number,
): Promise<Component> {
  const project_id = 'create' in cmd ? id : await requireComponentAdmin(tx, ctx, id)
  await requireProject(tx, ctx, project_id, 'project.configure')
  await lockProject(tx, ctx, project_id, true)
  await requireProject(tx, ctx, project_id, 'project.configure')
  const current =
    'edit' in cmd
      ? await tx
          .selectFrom('components')
          .select(fields)
          .where('project_id', '=', project_id)
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst()
      : undefined
  if ('edit' in cmd) {
    if (!current) throw new Problem('NOT_FOUND')
    checkVersion(current.version, version)
  }
  const input = 'edit' in cmd ? cmd.edit : cmd.create
  const name = (input.name ?? current!.name).normalize('NFC')
  const values = {
    name,
    lead_id:
      input.lead_id === undefined ? (current?.lead_id ?? null) : (input.lead_id?.toLowerCase() ?? null),
    auto_assign: input.auto_assign ?? current?.auto_assign ?? false,
    active: input.active ?? current?.active ?? true,
  }
  if (
    values.lead_id &&
    (current?.lead_id !== values.lead_id ||
      (values.active && !current?.active) ||
      (values.auto_assign && !current?.auto_assign)) &&
    !(await canAssign(tx, ctx, project_id, values.lead_id))
  )
    invalid('lead_id', 'NOT_ASSIGNABLE')
  let duplicates = tx
    .selectFrom('components')
    .select('id')
    .where('project_id', '=', project_id)
    .where(sql<boolean>`lower(name)=lower(${name}::text COLLATE pg_catalog."pg_c_utf8")`)
  if (current) duplicates = duplicates.where('id', '!=', current.id)
  if (await duplicates.executeTakeFirst()) throw new Problem('CONFLICT')
  const changes: Record<string, unknown> = {}
  for (const key of Object.keys(values) as (keyof typeof values)[]) {
    if (current?.[key] !== values[key]) changes[key] = { from: current?.[key] ?? null, to: values[key] }
  }
  if (current && !Object.keys(changes).length) return { ...current, version: Number(current.version) }
  const saved = current
    ? await tx
        .updateTable('components')
        .set({ ...values, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
        .where('id', '=', id)
        .returning(fields)
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('components')
        .values({ ...values, tenant_id: ctx.tenant_id, project_id })
        .returning(fields)
        .executeTakeFirstOrThrow()
  const action = current ? 'component.updated' : 'component.created'
  await audit(tx, ctx, { target_type: 'component', target_id: saved.id, action, changes })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_id: saved.id,
    aggregate_type: 'component',
    aggregate_version: saved.version,
    event_type: action,
    correlation_id: ctx.trace_id,
    payload: { project_id, fields: Object.keys(changes) },
  })
  return { ...saved, version: Number(saved.version) }
}
