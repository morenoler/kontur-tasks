import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { BoardInput } from '../../contracts/src/boards.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { boardRef, configurationStatuses, requireBoard } from './board-source.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { lockProject } from './issues.js'
import { requireProject } from './permissions.js'
import { filterVisible } from './filter-access.js'
import { prepareSearch } from './search.js'

export function boardHome(input: BoardInput) {
  const home = input.home_project_id ?? input.project_id
  if (!home || !!input.filter_id === !!input.project_id || (input.project_id && input.project_id !== home))
    invalid('project_id', 'ONE_SOURCE')
  return home
}

async function verify(tx: Tx, ctx: Context, home: string, input: BoardInput) {
  const { columns, layout, kind, quick_filters } = input
  if (kind !== 'KANBAN' && layout.backlog) invalid('layout.backlog', 'KANBAN_ONLY')
  if (kind !== 'SCRUM' && input.parallel_sprints) invalid('parallel_sprints', 'SCRUM_ONLY')
  if (layout.swimlanes === 'QUERY' && !layout.lanes.length) invalid('layout.lanes', 'REQUIRED')
  if (new Set(layout.card_fields).size !== layout.card_fields.length)
    invalid('layout.card_fields', 'DUPLICATE')
  const { statuses } = await configurationStatuses(tx, ctx, home, input.filter_id)
  const possible = new Map(statuses.map((s) => [s.id, s.category]))
  const seen = new Set<string>()
  for (const [i, column] of columns.entries()) {
    const { wip_min, wip_max } = column
    if (wip_min !== null && wip_max !== null && wip_min > wip_max)
      invalid('columns.' + i + '.wip_max', 'MINIMUM')
    for (const status of column.status_ids) {
      const field = 'columns.' + i + '.status_ids'
      if (!possible.has(status)) invalid(field, 'UNAVAILABLE')
      if (seen.has(status)) invalid(field, 'DUPLICATE')
      if ((possible.get(status) === 'DONE') !== (i === columns.length - 1)) invalid(field, 'FINAL_COLUMN')
      seen.add(status)
    }
  }
  if (statuses.some((s) => s.category === 'DONE' && !seen.has(s.id))) invalid('columns', 'DONE_REQUIRED')
  for (const [name, items] of [
    ['quick_filters', quick_filters],
    ['layout.lanes', layout.lanes],
  ] as const) {
    const names = new Set<string>()
    for (const [i, item] of items.entries()) {
      const label = item.name.normalize('NFC').toLowerCase()
      if (names.has(label)) invalid(name + '.' + i + '.name', 'DUPLICATE')
      names.add(label)
      try {
        await prepareSearch(tx, ctx, item.query)
      } catch (error) {
        if (error instanceof Problem && error.status === 422)
          throw new Problem(
            'VALIDATION_ERROR',
            (error.errors ?? []).map((e) => ({ ...e, field: name + '.' + i + '.query' })),
          )
        throw error
      }
    }
  }
}

function retain(items: { id?: string }[], previous: { id: string }[], field: string) {
  const old = new Set(previous.map((i) => i.id))
  for (const item of items) if (item.id && !old.delete(item.id)) invalid(field, 'UNKNOWN_OR_DUPLICATE')
  return [...old]
}
async function configure(tx: Tx, tenant_id: string, board_id: string, input: BoardInput) {
  const { columns, quick_filters } = input
  const old = await tx.selectFrom('board_columns').select('id').where('board_id', '=', board_id).execute()
  const removed = retain(columns, old, 'columns')
  await tx.deleteFrom('board_column_statuses').where('board_id', '=', board_id).execute()
  if (removed.length)
    await tx.deleteFrom('board_columns').where('id', 'in', removed).where('board_id', '=', board_id).execute()
  const mappings: { tenant_id: string; board_id: string; column_id: string; status_id: string }[] = []
  const touch = { version: sql<string>`version+1`, updated_at: new Date() }
  for (const [position, col] of columns.entries()) {
    const { id, name, name_en, status_ids, ...wip } = col
    const data = { position, name, name_en: name_en ?? name, ...wip }
    const column_id = id ?? randomUUID()
    if (id)
      await tx
        .updateTable('board_columns')
        .set({ ...data, ...touch })
        .where('id', '=', id)
        .where('board_id', '=', board_id)
        .execute()
    else
      await tx
        .insertInto('board_columns')
        .values({ ...data, id: column_id, tenant_id, board_id })
        .execute()
    for (const status_id of status_ids) mappings.push({ tenant_id, board_id, column_id, status_id })
  }
  if (mappings.length) await tx.insertInto('board_column_statuses').values(mappings).execute()
  const previous = await tx
    .selectFrom('board_quick_filters')
    .select('id')
    .where('board_id', '=', board_id)
    .execute()
  const lost = retain(quick_filters, previous, 'quick_filters')
  if (lost.length)
    await tx
      .deleteFrom('board_quick_filters')
      .where('id', 'in', lost)
      .where('board_id', '=', board_id)
      .execute()
  for (const [position, { id, name, query }] of quick_filters.entries()) {
    const data = { position, name, query }
    if (id)
      await tx
        .updateTable('board_quick_filters')
        .set({ ...data, ...touch })
        .where('id', '=', id)
        .where('board_id', '=', board_id)
        .execute()
    else
      await tx
        .insertInto('board_quick_filters')
        .values({ ...data, board_id, tenant_id })
        .execute()
  }
}

export async function writeBoard(tx: Tx, actor: Context, input: BoardInput, id?: string, version?: number) {
  const home = boardHome(input)
  const { tenant_id } = actor
  const previous = id ? await requireBoard(tx, actor, id, 'board.manage') : null
  if (previous && previous.home_project_id !== home) invalid('home_project_id', 'IMMUTABLE')
  await lockProject(tx, actor, home)
  await requireProject(tx, actor, home, 'board.manage')
  const { name, kind, project_id, filter_id, layout, parallel_sprints, estimate_unit } = input
  if (filter_id) {
    const filter = await tx
      .selectFrom('filters')
      .select('id')
      .where('id', '=', filter_id)
      .where(filterVisible(actor))
      .forShare()
      .executeTakeFirst()
    if (!filter) throw new Problem('NOT_FOUND')
  }
  if (id) {
    const locked = await tx
      .selectFrom('boards')
      .selectAll()
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirstOrThrow()
    await requireBoard(tx, actor, id, 'board.manage')
    checkVersion(locked.version, version)
    if (locked.kind === 'SCRUM') {
      const open = await tx
        .selectFrom('sprints')
        .select('state')
        .where('board_id', '=', id)
        .where('state', '!=', 'CLOSED')
        .execute()
      if (
        (open.length && kind !== 'SCRUM') ||
        (!parallel_sprints && open.filter((s) => s.state === 'ACTIVE').length > 1)
      )
        throw new Problem('CONFLICT')
    }
  }
  await verify(tx, actor, home, input)
  const data = {
    home_project_id: home,
    follows_workflow: false,
    project_id,
    filter_id,
    name,
    kind,
    layout,
    parallel_sprints,
    estimate_unit,
  }
  const row = id
    ? await tx
        .updateTable('boards')
        .set({ ...data, version: sql<string>`version+1`, updated_at: new Date() })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('boards')
        .values({ ...data, tenant_id })
        .returningAll()
        .executeTakeFirstOrThrow()
  await configure(tx, tenant_id, row.id, input)
  if (id && !layout.backlog)
    await tx
      .updateTable('board_ranks')
      .set({ in_backlog: false, updated_at: new Date(), version: sql<string>`version+1` })
      .where('board_id', '=', id)
      .where('in_backlog', '=', true)
      .execute()
  const action = id ? 'board.configured' : 'board.created'
  await audit(tx, actor, {
    action,
    target_type: 'board',
    target_id: row.id,
    changes: { kind, columns: input.columns.length, filters: input.quick_filters.length },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'board',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: actor.trace_id,
  })
  return boardRef(row)
}
