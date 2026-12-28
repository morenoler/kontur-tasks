import { csvExport } from '../../contracts/src/jobs.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { StoredJob } from '../../db/src/jobs-schema.js'
import type { Job, Accepted } from '../../contracts/src/jobs.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { paging } from './members.js'
import { audit, type Subject } from './audit.js'
import { emitEvent } from './events.js'
import { requireOrganizationAction } from './organization-policy.js'
import { lockAccess } from './access.js'

export const pending = ['QUEUED', 'RUNNING'] as const
export const jobChange = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
const address = (tenant: string, id: string) => '/api/v1/tenants/' + tenant + '/jobs/' + id

export async function jobEvent(tx: Tx, ctx: Subject, row: StoredJob, action: string) {
  await audit(tx, ctx, {
    target_type: 'job',
    target_id: row.id,
    action,
    changes: { kind: row.kind, state: row.state, error_count: row.error_count },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'job',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}
export async function enqueue(
  tx: Tx,
  ctx: Context,
  kind: Job['kind'],
  parameters: Record<string, unknown>,
  projects: string[],
  draft_id?: string,
): Promise<Accepted> {
  const { tenant_id } = ctx
  const row = await tx
    .insertInto('jobs')
    .values({
      tenant_id,
      kind,
      author_id: ctx.user_id,
      access_revision: ctx.access_revision,
      correlation_id: ctx.trace_id,
      draft_id: draft_id ?? null,
      parameters,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  if (projects.length)
    await tx
      .insertInto('job_projects')
      .values(projects.map((project_id) => ({ tenant_id, job_id: row.id, project_id })))
      .execute()
  await jobEvent(tx, ctx, row, 'job.queued')
  return { job_id: row.id, status_url: address(tenant_id, row.id) }
}
export async function busyProject(
  tx: Tx,
  ids: string[],
  when: 'archive' | 'switch' | 'publish',
  except?: string,
) {
  let q = tx
    .selectFrom('jobs as j')
    .innerJoin('job_projects as p', 'p.job_id', 'j.id')
    .select('j.id')
    .where('p.project_id', 'in', ids)
    .where('j.state', 'in', pending)
  if (when !== 'archive') q = q.where('j.kind', '=', 'WORKFLOW')
  if (when === 'switch') q = q.where('j.phase', '=', 'SWITCH')
  if (except) q = q.where('j.id', '!=', except)
  if (await q.executeTakeFirst()) throw new Problem(when === 'switch' ? 'CONFIG_MIGRATING' : 'CONFLICT')
}
export async function draftAvailable(tx: Tx, id: string) {
  const job = await tx
    .selectFrom('jobs')
    .select('id')
    .where('draft_id', '=', id)
    .where('state', 'in', pending)
    .executeTakeFirst()
  if (job) throw new Problem('CONFLICT')
}
function dto(ctx: Context, row: StoredJob): Job {
  const { id, kind, state, phase, progress, error_count, error_code, created_at, updated_at } = row
  const batch =
    kind === 'BATCH' && typeof row.parameters.plan_id === 'string'
      ? '/api/v1/tenants/' + row.tenant_id + '/batches/' + row.parameters.plan_id
      : null
  const format = kind === 'EXPORT' ? csvExport.shape.format.safeParse(row.parameters.format).data : undefined
  const ready =
    state === 'SUCCEEDED' &&
    row.result_expires_at &&
    row.access_revision === ctx.access_revision &&
    row.result_expires_at.getTime() > Date.now()
  return {
    id,
    version: Number(row.version),
    kind,
    state,
    phase,
    progress,
    error_count,
    error_code,
    created_at: created_at.toISOString(),
    updated_at: updated_at.toISOString(),
    ...(format ? { format } : {}),
    result_url:
      batch ??
      (ready && format && format !== 'CSV'
        ? '/api/v1/tenants/' + row.tenant_id + '/exports/' + id + '/file'
        : ready
          ? address(row.tenant_id, id) + (kind === 'REPORT' ? '/report' : '/result')
          : null),
    result_expires_at: ready ? row.result_expires_at!.toISOString() : null,
  }
}
export async function ownJob(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = tx.selectFrom('jobs').selectAll().where('id', '=', id).where('author_id', '=', ctx.user_id)
  const row = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}
export async function getJob(tx: Tx, ctx: Context, id: string) {
  return dto(ctx, await ownJob(tx, ctx, id))
}
export async function listJobs(tx: Tx, ctx: Context, secret: string, query: PageQuery) {
  const page = paging(ctx, secret, 'jobs', query)
  const after = page.position<{ time: string; id: string }>()
  let q = tx
    .selectFrom('jobs')
    .selectAll()
    .select(sql<string>`created_at::text`.as('at'))
    .where('author_id', '=', ctx.user_id)
  if (after) q = q.where(sql<boolean>`(created_at,id)<(${after.time}::timestamptz,${after.id}::uuid)`)
  const jobs = await q
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(page.size + 1)
    .execute()
  const output = page.finish(jobs, (j) => ({ time: j.at, id: j.id }))
  return { ...output, data: output.data.map((row) => dto(ctx, row)) }
}
export async function clearStaging(tx: Tx, job_id: string) {
  await tx.deleteFrom('workflow_migration_items').where('job_id', '=', job_id).execute()
}
export async function controlJob(tx: Tx, ctx: Context, id: string, version: number, retry: boolean) {
  await lockAccess(tx, ctx)
  const row = await ownJob(tx, ctx, id, true)
  checkVersion(row.version, version)
  if (row.kind === 'BATCH' && row.phase === 'FINISHED') throw new Problem('CONFLICT')
  if (retry) {
    if (row.state !== 'FAILED') throw new Problem('CONFLICT')
    // Earlier committed groups may themselves have changed the access revision.
    // The worker rechecks the current policy for each remaining group.
    if (row.kind === 'BATCH') await requireOrganizationAction(tx, ctx, 'bulk.use')
    else if (row.access_revision !== ctx.access_revision) throw new Problem('CONFLICT')
    if (row.kind === 'REPORT') {
      const run = await tx
        .selectFrom('report_runs')
        .select('id')
        .where('id', '=', String(row.parameters.run_id))
        .where('expires_at', '>', new Date())
        .executeTakeFirst()
      if (!run) throw new Problem('LINK_EXPIRED')
    }
    if (row.draft_id) {
      await draftAvailable(tx, row.draft_id)
      const projects = await tx
        .selectFrom('job_projects')
        .where('job_id', '=', id)
        .select('project_id')
        .execute()
      await busyProject(
        tx,
        projects.map((p) => p.project_id),
        'publish',
      )
      const original = await tx
        .selectFrom('workflow_drafts')
        .where('id', '=', row.draft_id)
        .select(['version', 'state'])
        .executeTakeFirstOrThrow()
      if (original.state !== 'DRAFT' || Number(original.version) !== row.parameters.version)
        throw new Problem('WORKFLOW_CHANGED')
    }
  } else {
    if (row.state !== 'QUEUED' && row.state !== 'RUNNING' && row.state !== 'FAILED')
      throw new Problem('CONFLICT')
    if (row.kind === 'BATCH') {
      const plan = await tx
        .updateTable('batch_plans')
        .set({ ...jobChange, state: 'CANCELLED' })
        .where('job_id', '=', row.id)
        .returning('id')
        .executeTakeFirstOrThrow()
      await tx
        .updateTable('batch_rows')
        .set({ ...jobChange, state: 'SKIPPED', error_code: 'CANCELLED', command: null, preview: null })
        .where('plan_id', '=', plan.id)
        .where('state', '=', 'PENDING')
        .execute()
    }
    await clearStaging(tx, row.id)
    if (row.kind === 'REPORT')
      await tx.deleteFrom('report_runs').where('id', '=', String(row.parameters.run_id)).execute()
  }
  const changed = await tx
    .updateTable('jobs')
    .set({
      ...jobChange,
      ...(retry
        ? { state: 'QUEUED' as const, phase: 'PREPARE' as const, error_count: 0, error_code: null }
        : { state: 'CANCELLED' as const, phase: 'FINISHED' as const }),
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await jobEvent(tx, ctx, changed, retry ? 'job.retried' : 'job.cancelled')
  return dto(ctx, changed)
}
