import { sql, type UpdateObject } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type { ReleaseCreate, ReleaseEdit } from '../../contracts/src/releases.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { lockProject } from './issues.js'
import { requireProject } from './permissions.js'
import { presentRelease, readRelease, type ReleaseRow } from './release-read.js'

async function announce(tx: Tx, ctx: Context, row: ReleaseRow, event: string) {
  const action = 'release.' + event
  await audit(tx, ctx, {
    action,
    target_type: 'release',
    target_id: row.id,
    changes: {
      project_id: row.project_id,
      state: row.state,
      merged_into_id: row.merged_into_id,
      name: row.name,
      start_date: row.start_date,
      target_date: row.target_date,
    },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'release',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
    payload: { project_id: row.project_id },
  })
  return presentRelease(row)
}
export async function saveRelease(
  tx: Tx,
  ctx: Context,
  id: string,
  event: string,
  fields: UpdateObject<DB, 'releases'> = {},
) {
  const row = await tx
    .updateTable('releases')
    .set({ ...fields, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  return announce(tx, ctx, row, event)
}
// All membership writers (including edits from a card) take the same project
// lock before changing any release. Lock both releases in a stable order.
export async function lockReleases(tx: Tx, ctx: Context, id: string, other?: string) {
  const { row } = await readRelease(tx, ctx, id, true)
  if (other === id) invalid('target_id', 'SAME_RELEASE')
  await lockProject(tx, ctx, row.project_id, true)
  await requireProject(tx, ctx, row.project_id, 'release.manage')
  const rows = await tx
    .selectFrom('releases')
    .selectAll()
    .where('project_id', '=', row.project_id)
    .where('id', 'in', other ? [id, other] : [id])
    .where('deleted_at', 'is', null)
    .orderBy('id')
    .forUpdate()
    .execute()
  const source = rows.find((r) => r.id === id),
    target = rows.find((r) => r.id === other)
  if (!source) throw new Problem('NOT_FOUND')
  if (other && !target) invalid('target_id', 'UNAVAILABLE')
  return { source, target }
}
export function checkPlanned(row: ReleaseRow) {
  if (row.state !== 'PLANNED' || row.archived_at) throw new Problem('CONFLICT')
}
export async function checkDependencies(tx: Tx, id: string, merging: boolean) {
  const plan = await tx
    .selectFrom('plan_release_members')
    .select('id')
    .where('release_id', '=', id)
    .executeTakeFirst()
  if (plan) throw new Problem('CONFLICT')
  if (merging) return
  const links = await tx
    .selectFrom('issue_releases')
    .select('id')
    .where('release_id', '=', id)
    .executeTakeFirst()
  const merged = await tx
    .selectFrom('releases')
    .select('id')
    .where('merged_into_id', '=', id)
    .executeTakeFirst()
  if (links || merged) throw new Problem('CONFLICT')
}
function dates(start: string | null, end: string | null) {
  if (start && end && start > end) invalid('target_date', 'BEFORE_START')
}
export async function createRelease(tx: Tx, ctx: Context, id: string, input: ReleaseCreate) {
  await lockProject(tx, ctx, id, true)
  await requireProject(tx, ctx, id, 'release.manage')
  dates(input.start_date ?? null, input.target_date ?? null)
  const row = await tx
    .insertInto('releases')
    .values({ ...input, name: input.name.normalize('NFC'), tenant_id: ctx.tenant_id, project_id: id })
    .returningAll()
    .executeTakeFirstOrThrow()
  return announce(tx, ctx, row, 'created')
}
export async function editRelease(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number | undefined,
  input: ReleaseEdit,
) {
  const { source } = await lockReleases(tx, ctx, id)
  checkVersion(source.version, version)
  checkPlanned(source)
  const values = {
    name: (input.name ?? source.name).normalize('NFC'),
    description: input.description ?? source.description,
    start_date: input.start_date === undefined ? source.start_date : input.start_date,
    target_date: input.target_date === undefined ? source.target_date : input.target_date,
  }
  dates(values.start_date, values.target_date)
  if ((Object.keys(values) as (keyof typeof values)[]).every((k) => source[k] === values[k]))
    return presentRelease(source)
  return saveRelease(tx, ctx, id, 'updated', values)
}
export async function releaseAction(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number | undefined,
  action: 'delete' | 'archive' | 'restore',
) {
  const { source } = await lockReleases(tx, ctx, id)
  checkVersion(source.version, version)
  if (action === 'delete') {
    checkPlanned(source)
    await checkDependencies(tx, id, false)
    await saveRelease(tx, ctx, id, 'deleted', { deleted_at: sql<Date>`clock_timestamp()` })
    return
  }
  if ((action === 'restore') !== !!source.archived_at) throw new Problem('CONFLICT')
  return saveRelease(tx, ctx, id, action === 'restore' ? 'restored' : 'archived', {
    archived_at: action === 'restore' ? null : sql<Date>`clock_timestamp()`,
  })
}
