import type { Tx } from '../../db/src/index.js'
import type { ScheduleInput } from '../../contracts/src/plan-model.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { sourcesOf } from './plan-access.js'
import { advance, editScenario, rejectCycle } from './plan-commands.js'
import { collectSources, liveIssues } from './plan-sources.js'
import { freeze, preview } from './plan-snapshots.js'
import { readResources } from './plan-resources.js'
import { checkPeriods } from './plan-capacity.js'
import { showScenario } from './plan-read.js'
import { schedulePlan } from './plan-schedule.js'

export async function recalculate(tx: Tx, ctx: Context, id: string, input: ScheduleInput, version?: number) {
  const state = await editScenario(tx, ctx, id, version)
  const { plan, options, proposals } = state
  if (!options.teams_enabled) throw new Problem('FEATURE_DISABLED')
  const resources = await readResources(tx, state)
  if (state.live.visible.size !== state.base.size || resources.partialLimits) throw new Problem('FORBIDDEN')
  checkPeriods(plan, resources.capacities, options)
  const at = new Date()
  const sources = await sourcesOf(tx, plan.id)
  const selection = await collectSources(tx, ctx, sources, options, at)
  if (selection.project_ids.some((id) => !plan.project_ids.includes(id))) invalid('sources', 'OUTSIDE_PLAN')
  // Keep the original issue set available for comparison even if an item
  // stopped matching a dynamic filter. New matches start with current values.
  const ids = new Set([...state.base.keys(), ...selection.issue_ids])
  if (ids.size > 10000) invalid('sources', 'LIMIT_EXCEEDED')
  const current = await liveIssues(tx, ctx, [...ids], plan.project_ids, options, at)
  if (current.visible.size !== ids.size) throw new Problem('CONFLICT')
  const locked = new Set(input.locked_issue_ids)
  for (const id of locked) if (!current.visible.has(id)) throw new Problem('NOT_FOUND')
  for (const [id, proposal] of proposals) {
    if (locked.has(id)) {
      // A lock preserves the proposal, including a date which happened to
      // equal its old base value and therefore had no stored delta.
      const prior = state.base.get(id)!.values
      proposal.changes = { start_date: prior.start_date, due_date: prior.due_date, ...proposal.changes }
    } else if (proposal.automatic) {
      delete proposal.changes.start_date
      delete proposal.changes.due_date
      proposal.automatic = false
    }
    const now = { ...current.visible.get(id)!, ...proposal.changes }
    if (now.start_date && now.due_date && now.start_date > now.due_date) invalid('changes', 'BEFORE_START')
  }
  state.base = freeze(current)
  state.live = current
  const { graph } = preview(state, [])
  const result = schedulePlan(graph, resources.capacities, input.locked_issue_ids)
  rejectCycle(result.cycle)
  for (const { issue_id, start_date, due_date } of result.changes) {
    const prior = proposals.get(issue_id)
    proposals.set(issue_id, { automatic: true, changes: { ...prior?.changes, start_date, due_date } })
  }
  const access = await advance(tx, ctx, state, 'scheduled', { refresh: at, skipped: result.skipped })
  return showScenario(tx, ctx, access)
}
