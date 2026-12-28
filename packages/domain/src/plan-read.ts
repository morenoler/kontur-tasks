import type { Tx } from '../../db/src/index.js'
import type { Scenario } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { accessScenario, type ScenarioAccess } from './plan-access.js'
import { preview, stateFor } from './plan-snapshots.js'
import { readResources } from './plan-resources.js'
import { teamLoads } from './plan-capacity.js'
import { individualLoads } from './plan-allocations.js'
import { dependencyStatus } from './plan-graph.js'
import { comparePlans } from './plan-differences.js'

export async function showScenario(tx: Tx, ctx: Context, access: ScenarioAccess): Promise<Scenario> {
  const state = await stateFor(tx, ctx, access)
  const { scenario, plan, live } = state
  const resources = await readResources(tx, state)
  const { capacities, allocations, releases } = resources
  const skipped = scenario.skipped.filter((s) => !s.issue_id || live.visible.has(s.issue_id))
  const calculated = preview(state, skipped)
  const status = dependencyStatus(calculated.graph)
  const teams = teamLoads(capacities, calculated.graph.rows)
  const person = individualLoads(allocations)
  const warnings = [
    ...calculated.warnings,
    ...status.warnings,
    ...teams.warnings,
    ...person.warnings,
    ...skipped,
  ]
  const incomplete =
    warnings.some((w) => w.code === 'INCOMPLETE') ||
    resources.partialLimits ||
    resources.partialEntries ||
    resources.partialReleases ||
    live.visible.size !== state.base.size
  return {
    id: scenario.id,
    name: scenario.name,
    version: Number(scenario.version),
    plan_id: plan.id,
    view: scenario.view_settings,
    can_manage: plan.can_manage,
    snapshot_at: scenario.snapshot_at.toISOString(),
    issues: calculated.issues,
    external: live.external,
    ancestors: live.ancestors,
    initiatives: live.initiatives,
    dependencies: status.dependencies,
    incomplete,
    warnings,
    skipped,
    capacities,
    loads: teams.loads,
    allocations,
    people: person.people,
    work: person.work,
    releases,
    comparison: null,
  }
}
export async function getScenario(tx: Tx, ctx: Context, id: string, compareTo?: string) {
  const access = await accessScenario(tx, ctx, id)
  const current = await showScenario(tx, ctx, access)
  if (compareTo) {
    const other = await accessScenario(tx, ctx, compareTo)
    // Independent plans may have different scopes. Resolve each under the
    // same caller's current permissions before comparing their visible rows.
    const before = await showScenario(tx, ctx, other)
    const comparison = comparePlans(before, current)
    // Return only labels needed to interpret the diff. A removed warning
    // may refer to a visible task outside the current plan.
    const risks = new Set(comparison.risks_removed.flatMap((w) => [w.issue_id, w.related_id]))
    const references = new Map<string, Pick<Scenario['issues'][number], 'issue_id' | 'key' | 'summary'>>()
    for (const { issue_id, key, summary } of [...before.ancestors, ...before.external, ...before.issues]) {
      if (risks.has(issue_id)) references.set(issue_id, { issue_id, key, summary })
    }
    const initiatives = new Set(comparison.changes.map((row) => row.before?.initiative_id))
    current.comparison = {
      ...comparison,
      baseline: {
        plan_id: before.plan_id,
        plan_name: other.plan.name,
        timezone: other.plan.timezone,
        name: before.name,
        version: before.version,
        snapshot_at: before.snapshot_at,
        incomplete: before.incomplete,
        initiatives: before.initiatives.filter((i) => initiatives.has(i.id)),
        references: [...references.values()],
      },
    }
  }
  return current
}
