import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import {
  catalogKind,
  type CatalogKind,
  type CatalogEntry,
  type CatalogQuery,
  type AddEntry,
  type EditEntry,
} from '../../contracts/src/dictionaries.js'
import { requireManager, type Context } from './context.js'
import { issueVisible, requireProject } from './permissions.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { lockAccess } from './access.js'
import { paging } from './members.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { statusCodes, typeCodes } from './project-templates.js'

const tables = {
  types: 'issue_types',
  statuses: 'statuses',
  priorities: 'priorities',
  resolutions: 'resolutions',
} as const
const references = {
  types: 'type_id',
  statuses: 'status_id',
  priorities: 'priority_id',
  resolutions: 'resolution_id',
} as const
// Reserve template codes even when no project has installed the templates yet.
const builtIn: Record<CatalogKind, readonly string[]> = {
  types: ['BUG', 'TASK', 'STORY', 'SUBTASK', 'EPIC', ...typeCodes],
  statuses: ['TODO', 'DOING', 'REVIEW', 'DONE', ...statusCodes],
  priorities: ['LOW', 'NORMAL', 'HIGH', 'CRITICAL'],
  resolutions: ['FIXED', 'DUPLICATE', 'WONT_DO'],
}

function dictionary(ctx: Context, path: string) {
  requireManager(ctx)
  const kind = catalogKind.safeParse(path)
  if (!kind.success) throw new Problem('NOT_FOUND')
  return kind.data
}
function applied(kind: CatalogKind, project?: string) {
  if (!project) return sql``
  if (kind === 'types')
    return sql`and exists(select from public.scheme_bindings b where b.tenant_id=c.tenant_id
   and b.project_id=${project}::uuid and b.type_id=c.id and b.active)`
  if (kind === 'statuses')
    return sql`and exists(select from public.boards b join public.board_column_statuses m
   on m.tenant_id=b.tenant_id and m.board_id=b.id where b.tenant_id=c.tenant_id and b.project_id=${project}::uuid and m.status_id=c.id)`
  return sql``
}
function shape(kind: CatalogKind) {
  if (kind === 'types') return sql`,c.level,c.parent_levels`
  if (kind === 'statuses') return sql`,c.category`
  return sql``
}

async function read(
  tx: Tx,
  ctx: Context,
  kind: CatalogKind,
  limit: number,
  query: CatalogQuery,
  last?: { position: number; id: string },
  id?: string,
) {
  const table = sql.table('public.' + tables[kind])
  const field = sql.ref('i.' + references[kind])
  // Restrict the aggregation to this page, once, with issue visibility applied
  // before both counts. Administrators have no override for issue visibility.
  const rows = await sql<CatalogEntry>`with items as (
   select c.id,c.code,c.name,c.name_en,c.position,c.active,c.version::float8 as version ${shape(kind)}
   from ${table} c where c.tenant_id=${ctx.tenant_id}::uuid
   ${id ? sql`and c.id=${id}::uuid` : sql``}
   ${query.active ? sql`and c.active=${query.active === 'true'}` : sql``}
   ${applied(kind, query.project_id)}
   ${last ? sql`and (c.position,c.id)>(${last.position},${last.id}::uuid)` : sql``}
   order by c.position,c.id limit ${limit}
 ), stats as (
   select ${field} as id,count(*) as issues,count(distinct i.project_id) as projects
   from public.issues i join items on items.id=${field}
   where ${issueVisible(ctx, 'i', false)}
   ${query.project_id ? sql`and i.project_id=${query.project_id}::uuid` : sql``}
   group by ${field}
 )
 select items.*,jsonb_build_object('issues',coalesce(stats.issues,0),'projects',coalesce(stats.projects,0)) as usage
 from items left join stats using(id) order by items.position,items.id`.execute(tx)
  return rows.rows
}
export async function listEntries(tx: Tx, ctx: Context, secret: string, path: string, query: CatalogQuery) {
  const kind = dictionary(ctx, path)
  if (query.project_id) await requireProject(tx, ctx, query.project_id)
  const page = paging(ctx, secret, 'catalogs/' + kind, query)
  return page.finish(
    await read(tx, ctx, kind, page.size + 1, query, page.position()),
    ({ position, id }) => ({ position, id }),
  )
}

function validate(kind: CatalogKind, d: AddEntry) {
  if ((kind === 'statuses') !== (d.category !== undefined)) invalid('category')
  if (kind === 'types') {
    if (
      d.level === undefined ||
      !d.parent_levels ||
      d.parent_levels.some((parent) => parent <= d.level!) ||
      (d.level === -1 && (d.parent_levels.length !== 1 || d.parent_levels[0] !== 0)) ||
      new Set(d.parent_levels).size !== d.parent_levels.length
    )
      invalid('parent_levels')
  } else if (d.level !== undefined || d.parent_levels !== undefined) invalid('level')
}

async function structuralCheck(tx: Tx, kind: CatalogKind, prior: CatalogEntry, patch: EditEntry) {
  const changing =
    (patch.category !== undefined && patch.category !== prior.category) ||
    (patch.level !== undefined && patch.level !== prior.level) ||
    (patch.parent_levels !== undefined && String(patch.parent_levels) !== String(prior.parent_levels))
  if (!changing && patch.active !== false) return
  if (kind === 'priorities') {
    if (prior.code === 'NORMAL') throw new Problem('CONFLICT')
    return
  }
  if (kind === 'resolutions') {
    const remaining = await tx
      .selectFrom('resolutions')
      .select('id')
      .where('id', '!=', prior.id)
      .where('active', '=', true)
      .executeTakeFirst()
    if (!remaining) throw new Problem('CONFLICT')
    return
  }
  if (builtIn[kind].includes(prior.code)) throw new Problem('CONFLICT')
  const id = prior.id
  const bound =
    kind === 'types'
      ? sql`select from public.scheme_bindings b where b.type_id=${id}::uuid and b.active
   union all select from public.field_contexts c where c.type_id=${id}::uuid`
      : sql`select from public.board_column_statuses m where m.status_id=${id}::uuid
    union all select from public.scheme_bindings b join public.transitions t on b.workflow_version_id=t.workflow_version_id
     where b.active and (t.from_status_id=${id}::uuid or t.to_status_id=${id}::uuid)`
  const inUse =
    await sql`select from public.issues where ${sql.id(references[kind])}=${id}::uuid union all ${bound} limit 1`.execute(
      tx,
    )
  if (inUse.rows.length) throw new Problem('CONFLICT')
}

type Target = { id: string; version: string }
async function receipt(tx: Tx, ctx: Context, kind: CatalogKind, row: Target) {
  const action = row.version === '1' ? 'catalog.created' : 'catalog.updated'
  await audit(tx, ctx, { action, target_type: kind, target_id: row.id, changes: { version: row.version } })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'catalog',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
    payload: { kind },
  })
  return (await read(tx, ctx, kind, 1, {}, undefined, row.id))[0]!
}
export async function addEntry(tx: Tx, ctx: Context, path: string, input: AddEntry) {
  const kind = dictionary(ctx, path)
  validate(kind, input)
  if (builtIn[kind].includes(input.code)) throw new Problem('CONFLICT')
  await lockAccess(tx, ctx)
  const base = {
    tenant_id: ctx.tenant_id,
    code: input.code,
    name: input.name,
    name_en: input.name_en,
    position: input.position,
  }
  const insert =
    kind === 'types'
      ? tx
          .insertInto('issue_types')
          .values({ ...base, level: input.level!, parent_levels: input.parent_levels! })
      : kind === 'statuses'
        ? tx.insertInto('statuses').values({ ...base, category: input.category! })
        : tx.insertInto(tables[kind]).values(base)
  const row = await insert
    .onConflict((c) => c.columns(['tenant_id', 'code']).doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  return receipt(tx, ctx, kind, row)
}
export async function editEntry(
  tx: Tx,
  ctx: Context,
  path: string,
  id: string,
  version: number,
  patch: EditEntry,
) {
  const kind = dictionary(ctx, path)
  await lockAccess(tx, ctx)
  const prior = (await read(tx, ctx, kind, 1, {}, undefined, id))[0]
  if (!prior) throw new Problem('NOT_FOUND')
  checkVersion(prior.version, version)
  validate(kind, { ...prior, ...patch })
  await structuralCheck(tx, kind, prior, patch)
  const row = await tx
    .updateTable(tables[kind])
    .set({ ...patch, updated_at: sql`clock_timestamp()`, version: sql`version+1` })
    .where('id', '=', id)
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  return receipt(tx, ctx, kind, row)
}
