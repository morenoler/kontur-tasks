import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { WorkImport, WorkRow } from '../../contracts/src/portfolio-work.js'
import type { Tx } from '../../db/src/index.js'
import type { BatchRow, Plan, PlannedRow } from '../../db/src/batch-schema.js'
import { lockAccess } from './access.js'
import { baseRow } from './batch-sources.js'
import { storeBatch } from './batch-store.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { importOrigin } from './import-origin.js'
import { lockProject } from './issues.js'
import { checkWorkPlan, inspectWork } from './portfolio-work-access.js'
import { mappedIssue, runWork, type WorkCommand } from './portfolio-work-command.js'

async function simulate(
  tx: Tx,
  ctx: Context,
  project: string,
  cmd: WorkCommand,
  used: Set<string>,
): Promise<PlannedRow> {
  const { previous, binding } = await mappedIssue(tx, ctx, project, cmd)
  if (previous && used.has(previous.id)) invalid('external_id', 'DUPLICATE_EXTERNAL_ID')
  if (previous) used.add(previous.id)
  await sql`SAVEPOINT portfolio_preview`.execute(tx)
  try {
    const result = await runWork(tx, ctx, project, cmd, binding)
    return {
      ...baseRow(previous, randomUUID()),
      project_id: project,
      command: { ...cmd, stamp: result.stamp },
      preview: result.preview,
      workflow_version_id: result.workflow_version_id,
      scheme_version_id: result.scheme_version_id,
    }
  } finally {
    await sql`ROLLBACK TO SAVEPOINT portfolio_preview`.execute(tx)
    await sql`RELEASE SAVEPOINT portfolio_preview`.execute(tx)
  }
}
export async function previewWork(
  tx: Tx,
  ctx: Context,
  secret: string,
  input: WorkImport,
  values: WorkRow[],
) {
  await lockAccess(tx, ctx)
  const { id: project } = await lockProject(tx, ctx, input.project_id, true)
  const allowed = await inspectWork(tx, ctx, project, values)
  const type_id = input.type_id.toLowerCase()
  if (!allowed.target_types.some((t) => t.id === type_id)) invalid('type_id', 'UNAVAILABLE_TYPE')
  const teams = new Map(input.teams.map((t) => [t.external, t.target_id.toLowerCase()]))
  const statuses = new Map(input.statuses.map((s) => [s.external, s]))
  const source = {
    source: input.source,
    connection_id: await importOrigin(tx, ctx, project, input.source, input.origin),
  }
  const used = new Set<string>()
  const rows: PlannedRow[] = []
  for (const data of values) {
    try {
      const team_id = teams.get(data.team)
      const state = statuses.get(data.status)
      if (!team_id || !state) invalid('mapping', 'MAPPING_REQUIRED')
      const status_id = state.target_id.toLowerCase(),
        resolution_id = state.resolution_id?.toLowerCase()
      const target = allowed.target_statuses.find((s) => s.id === status_id)
      if (!allowed.target_teams.some((t) => t.id === team_id) || !target) throw new Problem('NOT_FOUND')
      if (
        resolution_id &&
        (target.category !== 'DONE' || !allowed.resolutions.some((r) => r.id === resolution_id))
      )
        invalid('resolution_id', 'UNAVAILABLE')
      const cmd = {
        source,
        data,
        type_id,
        team_id,
        status_id,
        resolution_id,
        update_existing: input.update_existing,
      }
      rows.push(await simulate(tx, ctx, project, cmd, used))
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      rows.push({
        ...baseRow(undefined, randomUUID()),
        project_id: project,
        state: 'FAILED',
        error_code: error.errors?.[0]?.code ?? error.code,
      })
    }
  }
  return storeBatch(tx, ctx, secret, 'IMPORT', rows, {
    entity: 'PORTFOLIO',
    destination: project,
    source: input.source,
    connection_id: source.connection_id,
  })
}

export async function applyWork(tx: Tx, ctx: Context, plan: Plan, row: BatchRow) {
  await checkWorkPlan(tx, ctx, plan)
  const project = String(plan.parameters.destination)
  const cmd = row.command as WorkCommand & { stamp: string }
  if (
    row.project_id !== project ||
    cmd.source.connection_id !== plan.parameters.connection_id ||
    cmd.source.source !== plan.parameters.source
  )
    throw new Problem('CONFLICT')
  await lockProject(tx, ctx, project, true)
  const { previous, binding } = await mappedIssue(tx, ctx, project, cmd)
  if ((previous?.id ?? null) !== row.issue_id) invalid('external_id', 'MAPPING_CHANGED')
  if (previous) checkVersion(previous.version, Number(row.expected_version))
  const result = await runWork(tx, ctx, project, cmd, binding)
  // A changed assignment, workflow, default or transition is a new decision.
  // Let the W5 savepoint roll back every write and event of this row.
  if (
    result.stamp !== cmd.stamp ||
    result.workflow_version_id !== row.workflow_version_id ||
    result.scheme_version_id !== row.scheme_version_id
  )
    throw new Problem('WORKFLOW_CHANGED')
  await tx
    .updateTable('batch_rows')
    .set({ issue_id: result.saved.id, result_version: String(result.saved.version) })
    .where('id', '=', row.id)
    .execute()
}
