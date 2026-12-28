import { createHash } from 'node:crypto'
import { sql, type Generated, type ColumnType } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SheetTarget, SheetPreview, SheetDelivery } from '../../contracts/src/sheets.js'
import { type Context, activeContext } from './context.js'
import { exportGrid } from './exports.js'
import { columnLabel, type ExportCell } from './documents.js'
import { type IntegrationVault, delegatedAccess } from './integrations.js'
import { invalid, checkVersion, Problem } from './errors.js'
import { audit } from './audit.js'
import { emitEvent, type StoredEvent } from './events.js'

declare module '../../db/src/index.js' {
  interface DB {
    sheet_previews: {
      id: Generated<string>
      tenant_id: string
      owner_id: string
      version: ColumnType<string, string | number | undefined, string | number>
      job_id: string
      connection_id: string
      spreadsheet_id: string
      range_name: string
      digest: string
      expires_at: Date
      state: Generated<'PREVIEW' | 'QUEUED' | 'SENT' | 'CANCELLED'>
      event_id: string | null
      updated_at: Generated<Date>
      created_at: Generated<Date>
    }
  }
}

export function sheetRange(sheet: string, cell: string, width: number, height: number) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(cell)
  if (!match || !sheet.trim() || /[!:\\/?*[\]\p{Cc}]/u.test(sheet)) invalid('sheet')
  const column = Array.from(match[1]!).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) + width - 1
  const last = Number(match[2]) + height - 1
  if (column > 18278 || last > 10000000 || column * last > 10000000) invalid('start_cell', 'SHEET_TOO_LARGE')
  return "'" + sheet.replaceAll("'", "''") + "'!" + cell + ':' + columnLabel(column) + last
}

export type SheetRequest = { token: string; spreadsheet: string; range: string; values: ExportCell[][] }

async function resolveTarget(tx: Tx, ctx: Context, vault: IntegrationVault, job: string, connection: string) {
  const { grid, projectIds, expires } = await exportGrid(tx, ctx, job)
  const { external_account: account, access_token: token } = await delegatedAccess(
    tx,
    ctx,
    vault,
    connection,
    'SHEETS',
    projectIds,
  )
  const values = [grid.columns, ...grid.rows]
  const data = JSON.stringify(values)
  if (Buffer.byteLength(data, 'utf8') > 2 * 1024 * 1024) throw new Problem('PAYLOAD_TOO_LARGE')
  const digest = createHash('sha256').update(data).digest('hex')
  return { values, digest, token, account, expires }
}
export async function sheetPreview(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  job: string,
  target: SheetTarget,
): Promise<SheetPreview> {
  const { connection_id, spreadsheet_id } = target
  const data = await resolveTarget(tx, ctx, vault, job, connection_id)
  const row_count = data.values.length,
    column_count = data.values[0]!.length
  const range = sheetRange(target.sheet, target.start_cell, column_count, row_count)
  const { id } = await tx
    .insertInto('sheet_previews')
    .values({
      tenant_id: ctx.tenant_id,
      owner_id: ctx.user_id,
      job_id: job,
      connection_id,
      spreadsheet_id,
      range_name: range,
      digest: data.digest,
      expires_at: data.expires,
      event_id: null,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  return {
    id,
    connection_id,
    spreadsheet_id,
    version: 1,
    range,
    row_count,
    column_count,
    expires_at: data.expires.toISOString(),
    account: data.account,
    sample: data.values.slice(0, 6),
  }
}

export async function sheetState(tx: Tx, ctx: Context, id: string): Promise<SheetDelivery> {
  const row = await tx
    .selectFrom('sheet_previews as p')
    .leftJoin('deliveries as d', (join) =>
      join.onRef('d.event_id', '=', 'p.event_id').on('d.consumer', '=', 'sheet-write'),
    )
    .select(['p.version', 'p.state', 'd.state as transport', 'p.expires_at'])
    .where('p.id', '=', id)
    .where('p.owner_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.state === 'PREVIEW' && row.expires_at <= new Date()) throw new Problem('LINK_EXPIRED')
  const terminal = row.transport === 'UNKNOWN' || row.transport === 'FAILED' ? row.transport : null
  return {
    id,
    version: Number(row.version),
    state: row.state === 'QUEUED' && terminal ? terminal : row.state,
  }
}
const bump = { updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` }

async function checked(tx: Tx, ctx: Context, vault: IntegrationVault, id: string, lock = false) {
  let query = tx
    .selectFrom('sheet_previews')
    .selectAll()
    .where('owner_id', '=', ctx.user_id)
    .where('id', '=', id)
  if (lock) query = query.forUpdate()
  const row = await query.executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.expires_at <= new Date()) throw new Problem('LINK_EXPIRED')
  const data = await resolveTarget(tx, ctx, vault, row.job_id, row.connection_id)
  if (data.digest !== row.digest) throw new Problem('CONFLICT')
  return { row, data }
}

export async function confirmSheet(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  id: string,
  version?: number,
): Promise<SheetDelivery> {
  const { row } = await checked(tx, ctx, vault, id, true)
  checkVersion(row.version, version)
  if (row.state !== 'PREVIEW') throw new Problem('CONFLICT')
  const event_id = await emitEvent(
    tx,
    {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      correlation_id: ctx.trace_id,
      aggregate_type: 'sheet_preview',
      aggregate_id: id,
      aggregate_version: 2,
      event_type: 'sheet.confirmed',
    },
    ['journal', 'sheet-write'],
  )
  await tx
    .updateTable('sheet_previews')
    .set({ ...bump, state: 'QUEUED', event_id })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, {
    target_type: 'sheet_preview',
    target_id: id,
    action: 'sheet.confirmed',
    changes: { connection_id: row.connection_id },
  })
  return { id, version: 2, state: 'QUEUED' }
}

export async function prepareSheet(
  tx: Tx,
  vault: IntegrationVault,
  event: StoredEvent,
): Promise<SheetRequest | null> {
  if (!event.actor_id || event.event_type !== 'sheet.confirmed' || event.aggregate_type !== 'sheet_preview')
    throw new Problem('CONFLICT')
  const id = event.aggregate_id
  try {
    const ctx = await activeContext(tx, {
      tenant_id: event.tenant_id,
      user_id: event.actor_id,
      trace_id: event.correlation_id,
    })
    const { row, data } = await checked(tx, ctx, vault, id)
    if (row.state !== 'QUEUED' || row.event_id !== event.id) return null
    return { token: data.token, spreadsheet: row.spreadsheet_id, range: row.range_name, values: data.values }
  } catch (e) {
    if (!(e instanceof Problem) || e.status >= 500) throw e
    await tx
      .updateTable('sheet_previews')
      .set({ ...bump, state: 'CANCELLED' })
      .where('id', '=', id)
      .where('state', '=', 'QUEUED')
      .where('event_id', '=', event.id)
      .execute()
    return null
  }
}

export async function sheetSent(tx: Tx, event: StoredEvent) {
  const row = await tx
    .updateTable('sheet_previews')
    .set({ ...bump, state: 'SENT' })
    .where('id', '=', event.aggregate_id)
    .where('state', '=', 'QUEUED')
    .where('event_id', '=', event.id)
    .returning('connection_id')
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('connections')
    .set({ last_sync_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', row.connection_id)
    .where('state', '=', 'ACTIVE')
    .execute()
  await audit(
    tx,
    { tenant_id: event.tenant_id, user_id: event.actor_id!, trace_id: event.correlation_id },
    { target_type: 'sheet_preview', target_id: event.aggregate_id, action: 'sheet.sent' },
  )
}
