import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { PlanView, PlanWarning } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { checkVersion, Problem } from './errors.js'
import { accessScenario, type ScenarioAccess } from './plan-access.js'
import { saveSnapshot, stateFor, writeDeltas, type PlanState } from './plan-snapshots.js'
import { sourcesOf } from './plan-access.js'
import { syncCommitments } from './portfolio-sync.js'

export async function planEvent(
  tx: Tx,
  ctx: Context,
  type: 'plan' | 'scenario',
  row: { id: string; version: string },
  event: string,
) {
  const action = type + '.' + event
  await audit(tx, ctx, {
    target_type: type,
    target_id: row.id,
    action,
    changes: { version: Number(row.version) },
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: type,
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}

export async function editScenario(tx: Tx, ctx: Context, id: string, version?: number) {
  const access = await accessScenario(tx, ctx, id, true, true)
  checkVersion(access.scenario.version, version)
  return stateFor(tx, ctx, access)
}

export function rejectCycle(cycle: string[]) {
  if (cycle.length)
    throw new Problem(
      'CONFLICT',
      cycle.map((message, index) => ({
        field: 'cycle',
        code: 'DEPENDENCY_CYCLE',
        position: index + 1,
        message,
      })),
    )
}

type Revision = { name?: string; view?: PlanView; skipped?: PlanWarning[]; rewrite?: boolean; refresh?: Date }
export async function advance(
  tx: Tx,
  ctx: Context,
  state: PlanState,
  event: string,
  revision: Revision = {},
): Promise<ScenarioAccess> {
  const { plan, scenario } = state
  const snapshot = revision.refresh
    ? await saveSnapshot(tx, ctx, plan.id, await sourcesOf(tx, plan.id), revision.refresh, state.base)
    : undefined
  if (snapshot || revision.rewrite)
    await tx.deleteFrom('plan_changes').where('scenario_id', '=', scenario.id).execute()
  const changed = await tx
    .updateTable('plan_scenarios')
    .where('id', '=', scenario.id)
    .set({
      ...snapshot,
      name: revision.name,
      view_settings: revision.view,
      skipped: revision.skipped ? JSON.stringify(revision.skipped) : undefined,
      updated_at: new Date(),
      version: sql<string>`version+1`,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  if (snapshot || revision.rewrite)
    await writeDeltas(tx, ctx, scenario.id, changed.snapshot_id, state.base, state.proposals)
  if (snapshot || revision.rewrite) await syncCommitments(tx, ctx, state, changed)
  await planEvent(tx, ctx, 'scenario', changed, event)
  return { plan, scenario: changed }
}
