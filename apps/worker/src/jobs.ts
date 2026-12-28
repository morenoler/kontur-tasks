import { sql, type Updateable } from 'kysely'
import { withTenant, listActiveTenantIds, type Db, type Tx, type DB } from '../../../packages/db/src/index.js'
import type { StoredJob } from '../../../packages/db/src/jobs-schema.js'
import { activeContext, type Context } from '../../../packages/domain/src/context.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { clearStaging, jobEvent, jobChange, pending } from '../../../packages/domain/src/job-store.js'
import { readDraft, schemeScope } from '../../../packages/domain/src/workflow-model.js'
import { checkDraft } from '../../../packages/domain/src/workflow-drafts.js'
import { publish } from '../../../packages/domain/src/workflow-publish.js'
import { advanceBatch } from '../../../packages/domain/src/batch-worker.js'
import { expireBatches } from '../../../packages/domain/src/batch-store.js'
import { expireReports, prepareReport } from '../../../packages/domain/src/report-runs.js'
import { prepareExport, expireExports } from '../../../packages/domain/src/exports.js'

type Checkpoint = Updateable<DB['jobs']>
async function advanceWorkflow(tx: Tx, ctx: Context, job: StoredJob, limit: number): Promise<Checkpoint> {
  const id = job.draft_id!
  const version = Number(job.parameters.version)
  if (job.phase === 'SWITCH') {
    const { d, s, report } = await checkDraft(tx, ctx, id, version)
    if (!report.valid) throw new Problem('VALIDATION_ERROR')
    await publish(tx, ctx, s, d, job.id)
    await clearStaging(tx, job.id)
    return { phase: 'FINISHED', state: 'SUCCEEDED', progress: 100 }
  }
  const draft = await readDraft(tx, ctx, id)
  const scope = await schemeScope(tx, ctx, draft.scheme_id, draft.project_id)
  if (draft.state !== 'DRAFT' || draft.version !== version || draft.base_revision !== scope.revision)
    throw new Problem('WORKFLOW_CHANGED')
  const items = await tx
    .selectFrom('issues')
    .select(['id', 'status_id'])
    .where('project_id', 'in', scope.targets)
    .where('purged_at', 'is', null)
    .$if(!!job.cursor_id, (q) => q.where('id', '>', job.cursor_id!))
    .orderBy('id')
    .limit(limit + 1)
    .execute()
  const staged = items.slice(0, limit)
  const mapping = new Map(draft.replacements.map((r) => [r.from_status_id, r]))
  if (staged.length)
    await tx
      .insertInto('workflow_migration_items')
      .values(
        staged.map((item) => {
          const r = mapping.get(item.status_id)
          return {
            tenant_id: ctx.tenant_id,
            job_id: job.id,
            issue_id: item.id,
            from_status_id: item.status_id,
            to_status_id: r?.to_status_id ?? item.status_id,
            resolution_id: r?.resolution_id ?? null,
          }
        }),
      )
      .execute()
  // Phase-level progress does not expose counts of confidential issues.
  const more = items.length > limit
  return {
    state: 'RUNNING',
    phase: more ? 'PREPARE' : 'SWITCH',
    progress: more ? 25 : 80,
    cursor_id: staged.at(-1)?.id ?? job.cursor_id,
  }
}

async function processOne(tx: Tx, tenant_id: string, limit: number, maintain: boolean) {
  if (maintain) {
    await expireExports(tx)
    await expireReports(tx)
    await expireBatches(tx)
  }
  const enabled = sql<boolean>`(jobs.parameters->>'entity' IS DISTINCT FROM 'ASSET' OR public.module_enabled(jobs.tenant_id,'ASSETS')) AND (jobs.kind<>'REPORT' OR (
    public.module_enabled(jobs.tenant_id,'REPORTS') AND
    (public.module_enabled(jobs.tenant_id,'INTEGRATIONS') OR NOT EXISTS (
      SELECT FROM public.report_runs rr WHERE rr.tenant_id=jobs.tenant_id AND rr.id::text=jobs.parameters->>'run_id'
      AND coalesce(rr.parameters#>>'{input,report}',rr.parameters->>'report')='DELIVERY'
    ))))`
  const candidate = await tx
    .selectFrom('jobs')
    .select(['id', 'phase', 'version', 'kind'])
    .where(enabled)
    .where('state', 'in', pending)
    .orderBy('updated_at')
    .orderBy('id')
    .limit(1)
    .executeTakeFirst()
  if (!candidate) return 0
  // Consistent lock order with API cancellation and publication. Preparation
  // permits normal project writes. Only the switch takes an exclusive lock.
  const parent = tx
    .selectFrom('tenants')
    .select('id')
    .where('id', '=', tenant_id)
    .where('state', '=', 'ACTIVE')
  const tenant = await (
    candidate.phase === 'SWITCH' || candidate.kind === 'BATCH' ? parent.forNoKeyUpdate() : parent.forShare()
  ).executeTakeFirst()
  if (!tenant) return 0
  const job = await tx
    .selectFrom('jobs')
    .selectAll()
    .where('id', '=', candidate.id)
    .where(enabled)
    .where('version', '=', candidate.version)
    .where('state', 'in', pending)
    .forUpdate()
    .skipLocked()
    .executeTakeFirst()
  if (!job) return 0
  const subject = { tenant_id, user_id: job.author_id, trace_id: job.correlation_id }
  let change: Checkpoint
  await sql`SAVEPOINT job_batch`.execute(tx)
  try {
    const ctx = await activeContext(tx, subject)
    if (job.kind === 'BATCH') change = await advanceBatch(tx, ctx, job)
    else {
      if (ctx.access_revision !== job.access_revision) throw new Problem('FORBIDDEN')
      if (job.kind === 'REPORT') change = await prepareReport(tx, ctx, job)
      else if (job.kind === 'EXPORT') change = await prepareExport(tx, ctx, job)
      else change = await advanceWorkflow(tx, ctx, job, limit)
    }
  } catch (error) {
    // Never commit a partial atomic migration. Report only a stable error code,
    // not SQL, issue data or the contents of the draft.
    await sql`ROLLBACK TO SAVEPOINT job_batch`.execute(tx)
    change = {
      state: 'FAILED',
      error_code: error instanceof Problem ? error.code : 'INTERNAL_ERROR',
      error_count: job.error_count + 1,
    }
  }
  const updated = await tx
    .updateTable('jobs')
    .set({ ...jobChange, ...change })
    .where('id', '=', job.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  if (updated.state !== job.state) await jobEvent(tx, subject, updated, 'job.' + updated.state.toLowerCase())
  return 1
}

export async function runJobBatch(
  db: Db,
  options: { limit?: number; tenantId?: string; signal?: AbortSignal; steps?: number } = {},
) {
  const limit = options.limit ?? 200
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Invalid job batch size')
  const tenants = options.tenantId ? [options.tenantId] : await listActiveTenantIds(db)
  let count = 0
  const steps = options.steps ?? 1
  if (!Number.isInteger(steps) || steps < 1 || steps > 25) throw new RangeError('Invalid job step count')
  // Schedule a short round-robin burst. Every row gets a fresh transaction,
  // current permissions and a cancellation point, even on a large import.
  const active = new Set(tenants)
  for (let order = 0; order < steps && active.size; order++) {
    for (const id of active) {
      if (options.signal?.aborted) return count
      const advanced = await withTenant(db, id, (tx) => processOne(tx, id, limit, order === 0))
      if (!advanced) active.delete(id)
      count += advanced
    }
  }
  return count
}
