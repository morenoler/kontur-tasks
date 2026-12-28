import { sql, type ColumnType, type Generated, type Selectable } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { FilterGrant } from '../../contracts/src/search.js'
import { paging } from './members.js'
import { filterRole, filterVisible, type FilterRole } from './filter-access.js'
import { lockAccess, invalidateAccess } from './access.js'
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
  role: FilterRole
}

function present(row: Selectable<FilterRecord> & { favorite?: boolean; role?: FilterRole }): Filter {
  const { id, owner_id, name, jql, columns, version } = row
  return {
    id,
    owner_id,
    name,
    jql,
    columns,
    version: Number(version),
    role: row.role ?? 'OWNER',
    favorite: row.favorite ?? false,
  }
}

async function validated(tx: Tx, ctx: Context, data: FilterInput): Promise<FilterInput> {
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name || Array.from(name).length > 160 || /\p{Cc}/u.test(name)) invalid('name')
  const columns = checkedFields(data.columns, 'columns')
  if (!columns.length) invalid('columns')
  await prepareSearch(tx, ctx, data.jql)
  return { name, jql: data.jql, columns }
}

function accessible(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('filters')
    .selectAll()
    .select(filterRole(ctx.user_id).as('role'))
    .select(
      sql<boolean>`exists(select 1 from public.favorites f where f.tenant_id=filters.tenant_id
      and f.filter_id=filters.id and f.user_id=${ctx.user_id}::uuid)`.as('favorite'),
    )
    .where('tenant_id', '=', ctx.tenant_id)
    .where(filterVisible(ctx))
}

async function mutation(tx: Tx, ctx: Context, id: string, version?: number) {
  const row = await accessible(tx, ctx).where('id', '=', id).forUpdate().executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.role === 'VIEW') throw new Problem('FORBIDDEN')
  checkVersion(row.version, version)
  return present(row)
}

async function record(
  tx: Tx,
  ctx: Context,
  action: 'created' | 'updated' | 'deleted' | 'shared',
  filter: Filter,
) {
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
  let query = accessible(tx, ctx)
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
  const row = await accessible(tx, ctx).where('id', '=', id).executeTakeFirst()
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
    .where('tenant_id', '=', ctx.tenant_id)
    .returningAll()
    .executeTakeFirstOrThrow()
  const filter = present({ ...row, favorite: current.favorite, role: current.role })
  await record(tx, ctx, 'updated', filter)
  return filter
}

export async function deleteFilter(tx: Tx, ctx: Context, id: string, version?: number): Promise<void> {
  await lockAccess(tx, ctx)
  const current = await mutation(tx, ctx, id, version)
  if (current.role !== 'OWNER') throw new Problem('FORBIDDEN')
  const shared = await tx
    .selectFrom('filter_grants')
    .select('id')
    .where('filter_id', '=', id)
    .executeTakeFirst()
  if (shared) await invalidateAccess(tx, ctx)
  // The row lock also excludes a concurrent board FK assignment while we check usage.
  const boards =
    await sql`SELECT 1 FROM boards WHERE tenant_id = ${ctx.tenant_id}::uuid AND filter_id = ${id}::uuid LIMIT 1`.execute(
      tx,
    )
  const view = await tx.selectFrom('saved_views').select('id').where('filter_id', '=', id).executeTakeFirst()
  if (boards.rows.length || view) throw new Problem('CONFLICT')
  await tx
    .deleteFrom('filters')
    .where('id', '=', id)
    .where('owner_id', '=', ctx.user_id)
    .where('tenant_id', '=', ctx.tenant_id)
    .executeTakeFirstOrThrow()
  await record(tx, ctx, 'deleted', { ...current, version: current.version + 1 })
}

export async function listGrants(
  tx: Tx,
  ctx: Context,
  id: string,
  secret: string,
  query: { cursor?: string; limit?: number },
) {
  const filter = await getFilter(tx, ctx, id)
  if (filter.role !== 'OWNER') throw new Problem('FORBIDDEN')
  const page = paging(ctx, secret, 'grants/' + id, query)
  const after = page.position<string>()
  const rows = await tx
    .selectFrom('filter_grants')
    .select(['subject_id', 'role'])
    .where('filter_id', '=', id)
    .$if(!!after, (q) => q.where('subject_id', '>', after!))
    .orderBy('subject_id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows, (row) => row.subject_id)
}

export async function replaceGrants(
  tx: Tx,
  ctx: Context,
  id: string,
  grants: FilterGrant[],
  version?: number,
) {
  await lockAccess(tx, ctx)
  const current = await mutation(tx, ctx, id, version)
  if (current.role !== 'OWNER') throw new Problem('FORBIDDEN')
  const users = grants.map((g) => g.subject_id)
  if (users.length) {
    const active = await tx
      .selectFrom('memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .select('u.id')
      .where('u.id', 'in', users)
      .where('u.id', '!=', ctx.user_id)
      .where('u.form_service', '=', false)
      .where('m.state', '=', 'ACTIVE')
      .where('u.state', '=', 'ACTIVE')
      .execute()
    if (active.length !== users.length) invalid('grants', 'UNAVAILABLE')
  }
  const { tenant_id } = ctx
  // Removing a grant invalidates every saved reference that could otherwise
  // silently reappear after access is granted again.
  const retained = [ctx.user_id, ...users]
  await tx
    .deleteFrom('filter_subscriptions')
    .where('filter_id', '=', id)
    .where('recipient_id', 'not in', retained)
    .execute()
  await tx.deleteFrom('favorites').where('filter_id', '=', id).where('user_id', 'not in', retained).execute()
  await tx.deleteFrom('filter_grants').where('filter_id', '=', id).execute()
  if (grants.length)
    await tx
      .insertInto('filter_grants')
      .values(grants.map((g) => ({ ...g, filter_id: id, tenant_id })))
      .execute()
  const row = await tx
    .updateTable('filters')
    .where('id', '=', id)
    .set({ version: current.version + 1, updated_at: new Date() })
    .returningAll()
    .executeTakeFirstOrThrow()
  const filter = present({ ...row, favorite: current.favorite })
  await invalidateAccess(tx, ctx)
  await record(tx, ctx, 'shared', filter)
  return filter
}
