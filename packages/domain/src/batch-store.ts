import { checkWorkPlan, authorizeWork } from './portfolio-work-access.js'
import { checkAssetPlan } from './asset-sources.js'
import { sourceReport } from '../../contracts/src/source-import.js'
import { sql } from 'kysely'
import type { Plan, PlannedRow } from '../../db/src/batch-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { BatchItem, BatchPage } from '../../contracts/src/batches.js'
import { maxCsvRows } from '../../contracts/src/csv.js'
import { audit } from './audit.js'
import { lockAccess } from './access.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { enqueue, jobChange } from './job-store.js'
import { lockProject } from './issues.js'
import { paging } from './members.js'
import { requireOrganizationAction } from './organization-policy.js'
import { issueVisible } from './permissions.js'

export async function authorizeBatch(tx: Tx, ctx: Context) {
  await requireOrganizationAction(tx, ctx, 'bulk.use')
}

async function own(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = tx
    .selectFrom('batch_plans')
    .selectAll()
    .select(sql<boolean>`expires_at<=clock_timestamp()`.as('expired'))
    .where('id', '=', id)
    .where('actor_id', '=', ctx.user_id)
  const plan = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!plan) throw new Problem('NOT_FOUND')
  return plan
}
export async function getBatch(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  query: PageQuery = {},
): Promise<BatchPage> {
  const plan = await own(tx, ctx, id)
  if (plan.parameters.entity === 'PORTFOLIO')
    await authorizeWork(tx, ctx, String(plan.parameters.destination))
  const { actor_id, job_id, operation, expires_at } = plan
  const state = plan.state === 'PREVIEW' && plan.expired ? 'EXPIRED' : plan.state
  const show =
    plan.parameters.entity !== 'ASSET' && state === 'PREVIEW' && plan.access_revision === ctx.access_revision
  const base = tx.selectFrom('batch_rows as r').where('r.plan_id', '=', id)
  const counts = await base
    .select([
      sql<number>`count(*)::int`.as('total'),
      sql<number>`count(*) filter(where r.state='PENDING')::int`.as('pending'),
      sql<number>`count(*) filter(where r.state='SUCCEEDED')::int`.as('succeeded'),
      sql<number>`count(*) filter(where r.state='FAILED')::int`.as('failed'),
      sql<number>`count(*) filter(where r.state='SKIPPED')::int`.as('skipped'),
    ])
    .executeTakeFirstOrThrow()
  const page = paging(ctx, secret, 'batches/' + id, query)
  const position = page.position<{ row: number }>()
  const records = await base
    .leftJoin('issues as i', (j) => j.onRef('i.id', '=', 'r.issue_id').on(issueVisible(ctx, 'i', false)))
    .where('r.row_number', '>', position?.row ?? 0)
    .select([
      'r.row_number',
      'r.group_id',
      'r.root',
      'r.expected_version',
      'r.workflow_version_id',
      'r.scheme_version_id',
      'r.state',
      'r.error_code',
      'r.issue_id as stored_id',
      'i.id as issue_id',
      'i.key',
      'r.preview',
    ])
    .orderBy('r.row_number')
    .limit(page.size + 1)
    .execute()
  const items = records.map(
    ({ stored_id, preview, expected_version, workflow_version_id, scheme_version_id, ...row }): BatchItem => {
      const visible =
        plan.parameters.entity === 'ASSET' || !!row.issue_id || (!stored_id && operation === 'IMPORT')
      return {
        ...row,
        preview: show && visible ? preview : null,
        expected_version: visible && expected_version ? Number(expected_version) : null,
        workflow_version_id: visible ? workflow_version_id : null,
        scheme_version_id: visible ? scheme_version_id : null,
      }
    },
  )
  return {
    id,
    version: Number(plan.version),
    actor_id,
    job_id,
    operation,
    expires_at: expires_at.toISOString(),
    state,
    ...counts,
    ...(show && plan.parameters.source_report
      ? { source_report: sourceReport.parse(plan.parameters.source_report) }
      : {}),
    ...page.finish(items, (row) => ({ row: row.row_number })),
  }
}

export async function storeBatch(
  tx: Tx,
  ctx: Context,
  secret: string,
  operation: Plan['operation'],
  rows: PlannedRow[],
  parameters: Record<string, unknown> = {},
) {
  if (!rows.length || rows.length > (operation === 'IMPORT' ? maxCsvRows : 1000))
    invalid('selection', 'BATCH_SIZE')
  const plan = await tx
    .insertInto('batch_plans')
    .values({
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      access_revision: ctx.access_revision,
      operation,
      parameters,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  // Limit the number of parameters per statement for large imports.
  for (let i = 0; i < rows.length; i += 200)
    await tx
      .insertInto('batch_rows')
      .values(
        rows.slice(i, i + 200).map((row, n) => ({
          ...row,
          tenant_id: ctx.tenant_id,
          plan_id: plan.id,
          row_number: i + n + 1,
        })),
      )
      .execute()
  await audit(tx, ctx, {
    target_type: 'batch',
    target_id: plan.id,
    action: 'batch.previewed',
    changes: { operation, count: rows.length },
  })
  return getBatch(tx, ctx, secret, plan.id)
}

export async function executeBatch(tx: Tx, ctx: Context, id: string, version?: number) {
  await lockAccess(tx, ctx)
  const plan = await own(tx, ctx, id, true)
  if (plan.job_id)
    return { job_id: plan.job_id, status_url: '/api/v1/tenants/' + ctx.tenant_id + '/jobs/' + plan.job_id }
  if (plan.expired) throw new Problem('LINK_EXPIRED')
  checkVersion(plan.version, version)
  if (plan.state !== 'PREVIEW') throw new Problem('CONFLICT')
  const assets = plan.parameters.entity === 'ASSET'
  if (assets) await checkAssetPlan(tx, ctx, plan)
  if (plan.parameters.entity === 'PORTFOLIO') await checkWorkPlan(tx, ctx, plan)
  const pending = await tx
    .selectFrom('batch_rows')
    .select('project_id')
    .distinct()
    .where('plan_id', '=', id)
    .where('state', '=', 'PENDING')
    .execute()
  if (!pending.length) throw new Problem('CONFLICT')
  const projects = new Set(pending.flatMap((r) => (r.project_id ? [r.project_id] : [])))
  if (typeof plan.parameters.destination === 'string') projects.add(plan.parameters.destination)
  for (const project of [...projects].sort()) await lockProject(tx, ctx, project)
  const result = await enqueue(tx, ctx, 'BATCH', { plan_id: id, ...(assets ? { entity: 'ASSET' } : {}) }, [
    ...projects,
  ])
  const updated = await tx
    .updateTable('batch_plans')
    .set({ ...jobChange, state: 'EXECUTING', job_id: result.job_id })
    .where('id', '=', id)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .returning('id')
    .executeTakeFirst()
  if (!updated) throw new Problem('LINK_EXPIRED')
  await tx.updateTable('batch_rows').set({ preview: null }).where('plan_id', '=', id).execute()
  await audit(tx, ctx, {
    target_type: 'batch',
    target_id: id,
    action: 'batch.confirmed',
    changes: { operation: plan.operation, job_id: result.job_id },
  })
  return result
}

export async function expireBatches(tx: Tx) {
  await sql`with expired as (
  update public.batch_plans set state='EXPIRED',version=version+1,updated_at=clock_timestamp()
   where id in (select id from public.batch_plans where state='PREVIEW' and expires_at<=clock_timestamp()
     order by expires_at limit 10 for update skip locked)
   returning id
 ) update public.batch_rows set command=null,preview=null,
  error_code=case when state='PENDING' then 'LINK_EXPIRED' else error_code end,
  state=case when state='PENDING' then 'SKIPPED' else state end
  where plan_id in (select id from expired)`.execute(tx)
}
