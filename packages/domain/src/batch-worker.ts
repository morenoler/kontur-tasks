import { applyWork } from './portfolio-work.js'
import { applyAssetRow } from './asset-import-worker.js'
import { sql, type Updateable } from 'kysely'
import type { BatchRow, Plan } from '../../db/src/batch-schema.js'
import type { StoredJob } from '../../db/src/jobs-schema.js'
import type { Tx, DB } from '../../db/src/index.js'
import { audit } from './audit.js'
import { batchSources } from './batch-sources.js'
import { authorizeBatch } from './batch-store.js'
import { importRecord } from './csv-import.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { editIssue, type EditIssue } from './issues.js'
import { jobChange } from './job-store.js'
import { changeLifecycle } from './lifecycle.js'
import { executeMove } from './move.js'
import { transitionIssue, type TransitionCommand } from './transitions.js'

async function applyGroup(tx: Tx, ctx: Context, plan: Plan, root: BatchRow, group: BatchRow[]) {
  await authorizeBatch(tx, ctx)
  if (plan.parameters.entity === 'ASSET') return applyAssetRow(tx, ctx, plan, root)
  if (plan.parameters.entity === 'PORTFOLIO') return applyWork(tx, ctx, plan, root)
  if (plan.operation === 'IMPORT') return importRecord(tx, ctx, root)
  const ids = group.map((row) => row.issue_id!)
  const sources = await batchSources(tx, ctx, ids, plan.operation === 'DELETE')
  const expected = new Map<string, number>()
  for (const row of group) {
    const source = sources.get(row.issue_id!)
    if (!source) throw new Problem('NOT_FOUND')
    checkVersion(source.version, Number(row.expected_version))
    if (
      source.workflow_version_id !== row.workflow_version_id ||
      source.scheme_version_id !== row.scheme_version_id ||
      source.project_id !== row.project_id
    )
      throw new Problem('WORKFLOW_CHANGED')
    expected.set(source.id, Number(row.expected_version))
  }
  const id = root.issue_id!
  const version = Number(root.expected_version)
  switch (plan.operation) {
    case 'MOVE':
      await executeMove(tx, ctx, sources.get(id)!, root, group, expected)
      break
    case 'ARCHIVE':
    case 'DELETE':
      await changeLifecycle(
        tx,
        ctx,
        id,
        plan.operation === 'ARCHIVE' ? 'archive' : 'delete',
        version,
        expected,
      )
      break
    case 'EDIT':
    case 'SECURITY':
      await editIssue(tx, ctx, id, root.command as EditIssue, version)
      break
    case 'TRANSITION':
      await transitionIssue(tx, ctx, id, root.command as TransitionCommand, version)
      break
    default:
      throw new Problem('CONFLICT')
  }
}

export async function advanceBatch(tx: Tx, ctx: Context, job: StoredJob): Promise<Updateable<DB['jobs']>> {
  const plan = await tx
    .selectFrom('batch_plans')
    .selectAll()
    .where('job_id', '=', job.id)
    .where('actor_id', '=', ctx.user_id)
    .where('state', '=', 'EXECUTING')
    .forUpdate()
    .executeTakeFirst()
  if (!plan) throw new Problem('CONFLICT')
  const rows = tx.selectFrom('batch_rows').where('plan_id', '=', plan.id)
  const root = await rows
    .where('root', '=', true)
    .where('state', '=', 'PENDING')
    .selectAll()
    .orderBy('execution_order')
    .orderBy('row_number')
    .limit(1)
    .forUpdate()
    .executeTakeFirst()
  if (root) {
    const group =
      plan.operation === 'IMPORT'
        ? [root]
        : await rows
            .where('group_id', '=', root.group_id)
            .selectAll()
            .orderBy('row_number')
            .forUpdate()
            .execute()
    // An unexpected infrastructure error aborts the job checkpoint and leaves
    // this group pending. Domain errors are final and require a fresh preview.
    await sql`SAVEPOINT batch_group`.execute(tx)
    let error_code: string | null = null
    try {
      await applyGroup(tx, ctx, plan, root, group)
      await sql`RELEASE SAVEPOINT batch_group`.execute(tx)
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      await sql`ROLLBACK TO SAVEPOINT batch_group`.execute(tx)
      error_code = error.errors?.[0]?.code ?? error.code
    }
    await tx
      .updateTable('batch_rows')
      .set({
        ...jobChange,
        command: null,
        preview: null,
        state: error_code
          ? sql<
              'FAILED' | 'SKIPPED'
            >`case when root and ${error_code}::text<>'PARENT_FAILED' then 'FAILED' else 'SKIPPED' end`
          : 'SUCCEEDED',
        error_code: error_code
          ? sql<string>`case when root then ${error_code}::text else 'PARENT_FAILED' end`
          : null,
      })
      .where('plan_id', '=', plan.id)
      .where('group_id', '=', root.group_id)
      .execute()
    await audit(tx, ctx, {
      target_type: 'batch',
      target_id: plan.id,
      action: 'batch.group',
      outcome: error_code ? 'ERROR' : 'SUCCESS',
      changes: { operation: plan.operation, row_number: root.row_number, count: group.length, error_code },
    })
  }
  const {
    total,
    left,
    failures: excluded,
    success,
  } = plan.operation === 'IMPORT'
    ? await tx
        .selectFrom('batch_plans')
        .select([
          'import_total as total',
          'import_pending as left',
          'import_failed as failures',
          'import_success as success',
        ])
        .where('id', '=', plan.id)
        .executeTakeFirstOrThrow()
    : await rows
        .select([
          sql<number>`count(*)::int`.as('total'),
          sql<number>`count(*) filter(where state='PENDING')::int`.as('left'),
          sql<number>`count(*) filter(where state in ('FAILED','SKIPPED'))::int`.as('failures'),
          sql<number>`count(*) filter(where state='SUCCEEDED')::int`.as('success'),
        ])
        .executeTakeFirstOrThrow()
  // Matching a snapshot that is already current requires no write and is not an error.
  const failures = excluded - (plan.parameters.entity === 'ASSET' ? Number(plan.parameters.unchanged) : 0)
  if (!left)
    await tx
      .updateTable('batch_plans')
      .set({ ...jobChange, state: 'FINISHED' })
      .where('id', '=', plan.id)
      .execute()
  return {
    state: left ? 'RUNNING' : failures ? (success ? 'PARTIAL' : 'FAILED') : 'SUCCEEDED',
    phase: left ? 'PREPARE' : 'FINISHED',
    progress: Math.floor(((total - left) * 100) / total),
    error_count: failures,
    error_code: !left && failures ? 'BATCH_ERRORS' : null,
  }
}
