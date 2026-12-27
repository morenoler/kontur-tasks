import { sql, type ColumnType, type Generated, type Selectable } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { decodeCursor, encodeCursor, pageResult, pageSize } from './pagination.js'
import { checkedFields, prepareSearch } from './search.js'

type RecordVersion = ColumnType<string, number | undefined, number>
type FilterRecord = {
  tenant_id: string
  id: Generated<string>
  owner_id: string
  name: string
  jql: string
  columns: string[]
  version: RecordVersion
  created_at: Generated<Date>
  updated_at: Generated<Date>
}

declare module '../../db/src/index.js' {
  interface DB {
    filters: FilterRecord
  }
}

export interface FilterInput {
  name: string
  jql: string
  columns: string[]
}
export interface Filter extends FilterInput {
  id: string
  owner_id: string
  version: number
  favorite: boolean
}

function present(row: Selectable<FilterRecord> & { favorite?: boolean }): Filter {
  const { id, owner_id, name, jql, columns, version } = row
  return { id, owner_id, name, jql, columns, version: Number(version), favorite: row.favorite ?? false }
}

async function validated(tx: Tx, ctx: Context, data: FilterInput): Promise<FilterInput> {
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name || Array.from(name).length > 160 || /\p{Cc}/u.test(name)) invalid('name')
  const columns = checkedFields(data.columns, 'columns')
  if (!columns.length) invalid('columns')
  await prepareSearch(tx, ctx, data.jql)
  return { name, jql: data.jql, columns }
}

function owned(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('filters')
    .selectAll()
    .select(
      sql<boolean>`exists(select 1 from public.favorites f where f.tenant_id=filters.tenant_id
      and f.filter_id=filters.id and f.user_id=${ctx.user_id}::uuid)`.as('favorite'),
    )
    .where('tenant_id', '=', ctx.tenant_id)
    .where('owner_id', '=', ctx.user_id)
}

async function mutation(tx: Tx, ctx: Context, id: string, version?: number) {
  const row = await owned(tx, ctx).where('id', '=', id).forUpdate().executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  return present(row)
}

async function record(tx: Tx, ctx: Context, action: 'created' | 'updated' | 'deleted', filter: Filter) {
  // The text and name of a private query are not metadata for other members or administrators.
  await audit(tx, ctx, { action: 'filter.' + action, target_type: 'filter', target_id: filter.id })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'filter',
    aggregate_id: filter.id,
    aggregate_version: filter.version,
    event_type: 'filter.' + action,
    correlation_id: ctx.trace_id,
  })
}

export async function listFilters(
  tx: Tx,
  ctx: Context,
  secret: string,
  input: { cursor?: string; limit?: number } = {},
) {
  const limit = pageSize(input.limit)
  const scope = {
    tenant_id: ctx.tenant_id,
    user_id: ctx.user_id,
    access_revision: ctx.access_revision,
    query: { operation: 'filters.list', limit },
  }
  let query = owned(tx, ctx)
  if (input.cursor !== undefined) {
    const position = decodeCursor<{ name: string; id: string }>(secret, scope, input.cursor)
    query = query.where((eb) =>
      eb.or([
        eb('name', '>', position.name),
        eb.and([eb('name', '=', position.name), eb('id', '>', position.id)]),
      ]),
    )
  }
  const rows = await query
    .orderBy('name')
    .orderBy('id')
    .limit(limit + 1)
    .execute()
  return pageResult(rows.map(present), limit, ({ name, id }) => encodeCursor(secret, scope, { name, id }))
}

export async function getFilter(tx: Tx, ctx: Context, id: string): Promise<Filter> {
  const row = await owned(tx, ctx).where('id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return present(row)
}

export async function createFilter(tx: Tx, ctx: Context, input: FilterInput): Promise<Filter> {
  const data = await validated(tx, ctx, input)
  const row = await tx
    .insertInto('filters')
    .values({ ...data, tenant_id: ctx.tenant_id, owner_id: ctx.user_id })
    .returningAll()
    .executeTakeFirstOrThrow()
  const filter = present(row)
  await record(tx, ctx, 'created', filter)
  return filter
}

export async function updateFilter(
  tx: Tx,
  ctx: Context,
  id: string,
  patch: Partial<FilterInput>,
  version?: number,
): Promise<Filter> {
  const current = await mutation(tx, ctx, id, version)
  const fields = Object.keys(patch)
  if (!fields.length || fields.some((key) => !['name', 'jql', 'columns'].includes(key))) invalid('body')
  const data = await validated(tx, ctx, { ...current, ...patch })
  const row = await tx
    .updateTable('filters')
    .set({ ...data, updated_at: new Date(), version: current.version + 1 })
    .where('id', '=', id)
    .where('owner_id', '=', ctx.user_id)
    .where('tenant_id', '=', ctx.tenant_id)
    .returningAll()
    .executeTakeFirstOrThrow()
  const filter = present({ ...row, favorite: current.favorite })
  await record(tx, ctx, 'updated', filter)
  return filter
}

export async function deleteFilter(tx: Tx, ctx: Context, id: string, version?: number): Promise<void> {
  const current = await mutation(tx, ctx, id, version)
  // The row lock also excludes a concurrent board FK assignment while we check usage.
  const boards =
    await sql`SELECT 1 FROM boards WHERE tenant_id = ${ctx.tenant_id}::uuid AND filter_id = ${id}::uuid LIMIT 1`.execute(
      tx,
    )
  if (boards.rows.length) throw new Problem('CONFLICT')
  await tx
    .deleteFrom('filters')
    .where('id', '=', id)
    .where('owner_id', '=', ctx.user_id)
    .where('tenant_id', '=', ctx.tenant_id)
    .executeTakeFirstOrThrow()
  await record(tx, ctx, 'deleted', { ...current, version: current.version + 1 })
}
