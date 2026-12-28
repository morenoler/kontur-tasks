import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { OpsServiceRow, OnCallShiftRow } from '../../db/src/ops-services-schema.js'
import type {
  OnCallShiftInput,
  OnCallShift,
  OnCallDuty,
  OnCallQuery,
  OnCallShifts,
} from '../../contracts/src/ops-services.js'
import { manager, type Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { paging } from './members.js'
import { dateAt, eventInstant } from './time.js'
import { requireProject } from './permissions.js'
import { recordOpsChange, requireOpsService, respondersIn } from './ops-services.js'

function instant(input: string) {
  try {
    return new Date(eventInstant(input))
  } catch {
    invalid('time', 'INVALID_DATETIME')
  }
}
const shiftDto = (row: OnCallShiftRow & { user_name: string }): OnCallShift => ({
  id: row.id,
  version: Number(row.version),
  team_id: row.team_id,
  user_id: row.user_id,
  user_name: row.user_name,
  start_at: row.start_at.toISOString(),
  end_at: row.end_at.toISOString(),
  time_zone: row.time_zone,
  override: row.override,
})

async function canManage(tx: Tx, actor: Context, service: OpsServiceRow) {
  const grant = await requireProject(tx, actor, service.project_id)
  if (grant.role !== 'project_admin' || !grant.permissions.includes('project.configure')) return false
  if (manager(actor)) return true
  const team = await tx
    .selectFrom('teams')
    .select('owner_id')
    .where('id', '=', service.team_id)
    .executeTakeFirstOrThrow()
  if (team.owner_id === actor.user_id) return true
  // Команда может обслуживать несколько проектов. Право редактировать один
  // сервис не должно давать доступ к замене дежурного во всех остальных.
  const restricted = await tx
    .selectFrom('services as s')
    .where('s.team_id', '=', service.team_id)
    .where(
      sql<boolean>`not exists (select from public.project_access a where a.project_id=s.project_id and a.tenant_id=s.tenant_id
      and a.user_id=${actor.user_id}::uuid and a.role='project_admin' and not ('project.configure'=any(a.denies)))`,
    )
    .select('s.id')
    .executeTakeFirst()
  return !restricted
}

export async function requireShiftAdmin(tx: Tx, actor: Context, serviceId: string, lock = false) {
  if (lock)
    await tx.selectFrom('services').select('id').where('id', '=', serviceId).forShare().executeTakeFirst()
  const service = await requireOpsService(tx, actor, serviceId, 'manage')
  if (lock)
    await tx
      .selectFrom('teams')
      .select('id')
      .where('id', '=', service.team_id)
      .forUpdate()
      .executeTakeFirstOrThrow()
  if (!(await canManage(tx, actor, service))) throw new Problem('FORBIDDEN')
  return service
}

function roster(tx: Tx, teamId: string) {
  return tx
    .selectFrom('on_call_shifts as shift')
    .innerJoin('users as usr', 'usr.id', 'shift.user_id')
    .selectAll('shift')
    .select('usr.name as user_name')
    .where('shift.team_id', '=', teamId)
    .where('shift.deleted_at', 'is', null)
}

function teamResponders(tx: Tx, service: OpsServiceRow) {
  return respondersIn(tx, service.project_id)
    .innerJoin('team_members as tm', 'tm.user_id', 'u.id')
    .where('tm.team_id', '=', service.team_id)
}

export async function listOnCallShifts(
  tx: Tx,
  actor: Context,
  secret: string,
  serviceId: string,
  query: OnCallQuery,
): Promise<OnCallShifts> {
  const service = await requireOpsService(tx, actor, serviceId)
  const can_manage = await canManage(tx, actor, service)
  const page = paging(actor, secret, 'opsService.shifts', {
    ...query,
    serviceId,
    team: service.team_id,
    version: service.version,
  })
  const cursor = page.position<{ start_at: string; id: string }>()
  let rows = roster(tx, service.team_id)
  if (!can_manage)
    rows = rows.where('shift.user_id', 'in', teamResponders(tx, service).clearSelect().select('u.id'))
  const from = query.from ? instant(query.from) : null,
    to = query.to ? instant(query.to) : null
  if (from && to && from >= to) invalid('to', 'INVALID_RANGE')
  if (from) rows = rows.where('shift.end_at', '>', from)
  if (to) rows = rows.where('shift.start_at', '<', to)
  if (cursor)
    rows = rows.where(
      sql<boolean>`(shift.start_at,shift.id)>(${cursor.start_at}::timestamptz,${cursor.id}::uuid)`,
    )
  const result = await rows
    .orderBy('shift.start_at')
    .orderBy('shift.id')
    .limit(page.size + 1)
    .execute()
  return { ...page.finish(result.map(shiftDto), ({ start_at, id }) => ({ start_at, id })), can_manage }
}

export async function dutyFor(tx: Tx, service: OpsServiceRow, at: Date): Promise<OnCallDuty> {
  const shift = await roster(tx, service.team_id)
    .where('shift.user_id', 'in', teamResponders(tx, service).clearSelect().select('u.id'))
    .where('shift.start_at', '<=', at)
    .where('shift.end_at', '>', at)
    .orderBy('shift.override', 'desc')
    .orderBy('shift.start_at', 'desc')
    .orderBy('shift.id')
    .executeTakeFirst()
  if (shift)
    return {
      at: at.toISOString(),
      shift: shiftDto(shift),
      responder: { id: shift.user_id, name: shift.user_name },
      fallback: false,
    }
  const owner = await respondersIn(tx, service.project_id)
    .where('u.id', '=', service.owner_id)
    .executeTakeFirst()
  return { at: at.toISOString(), shift: null, responder: owner ?? null, fallback: true }
}
export async function onCallDuty(tx: Tx, actor: Context, serviceId: string, at?: string) {
  const service = await requireOpsService(tx, actor, serviceId)
  return dutyFor(tx, service, at ? instant(at) : new Date())
}

async function current(tx: Tx, teamId: string, shiftId: string, version?: number) {
  const row = await roster(tx, teamId).where('shift.id', '=', shiftId).forUpdate('shift').executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  return row
}
const updated = { updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` }
export async function saveOnCallShift(
  tx: Tx,
  actor: Context,
  serviceId: string,
  input: OnCallShiftInput,
  shiftId?: string,
  version?: number,
) {
  const service = await requireShiftAdmin(tx, actor, serviceId, true)
  const { team_id } = service
  if (shiftId) await current(tx, team_id, shiftId, version)
  const start_at = instant(input.start_at),
    end_at = instant(input.end_at)
  if (start_at >= end_at) invalid('end_at', 'INVALID_RANGE')
  try {
    dateAt(start_at.toISOString(), input.time_zone)
  } catch {
    invalid('time_zone', 'INVALID_ZONE')
  }
  const user = await teamResponders(tx, service).where('u.id', '=', input.user_id).executeTakeFirst()
  if (!user) invalid('user_id', 'RESPONDER_REQUIRED')
  const patch = { ...input, team_id, start_at, end_at }
  let saved: OnCallShiftRow
  try {
    saved = shiftId
      ? await tx
          .updateTable('on_call_shifts')
          .set({ ...patch, ...updated })
          .where('id', '=', shiftId)
          .returningAll()
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('on_call_shifts')
          .values({ ...patch, tenant_id: actor.tenant_id })
          .returningAll()
          .executeTakeFirstOrThrow()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23P01') throw new Problem('CONFLICT')
    throw error
  }
  await recordOpsChange(tx, actor, 'on_call_shift', saved, shiftId ? 'updated' : 'created')
  return shiftDto({ ...saved, user_name: user.name })
}

export async function deleteOnCallShift(
  tx: Tx,
  actor: Context,
  serviceId: string,
  shiftId: string,
  version?: number,
) {
  const service = await requireShiftAdmin(tx, actor, serviceId, true)
  const existing = await current(tx, service.team_id, shiftId, version)
  const saved = await tx
    .updateTable('on_call_shifts')
    .set({ ...updated, deleted_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', existing.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await recordOpsChange(tx, actor, 'on_call_shift', saved, 'deleted')
}
