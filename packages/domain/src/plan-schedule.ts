import type { PlanCapacity, PlanWarning } from '../../contracts/src/plan-model.js'
import { estimate, groupPeriods, reserve, reserveFixed, sumEstimates, teamPeriods } from './plan-capacity.js'
import { connections, findCycle, type DatedIssue, type PlanGraph, type PlanningRow } from './plan-graph.js'

function first(a: PlanningRow, b: PlanningRow) {
  if (a.priority_order !== b.priority_order) return a.priority_order > b.priority_order
  if (a.rank !== b.rank) {
    if (a.rank === null) return false
    if (b.rank === null) return true
    if (BigInt(a.rank) !== BigInt(b.rank)) return BigInt(a.rank) < BigInt(b.rank)
  }
  return a.issue_id < b.issue_id
}

// The heap is ordered only among tasks whose predecessors have all been
// considered. A newly unblocked task may outrank one that was ready earlier.
class Ready {
  private rows: PlanningRow[] = []
  push(value: PlanningRow) {
    let i = this.rows.length
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2)
      if (!first(value, this.rows[parent]!)) break
      this.rows[i] = this.rows[parent]!
      i = parent
    }
    this.rows[i] = value
  }
  pop() {
    const next = this.rows[0]
    const last = this.rows.pop()
    if (!this.rows.length || !last) return next
    let i = 0
    while (2 * i + 1 < this.rows.length) {
      let child = 2 * i + 1
      if (this.rows[child + 1] && first(this.rows[child + 1]!, this.rows[child]!)) child++
      if (!first(this.rows[child]!, last)) break
      this.rows[i] = this.rows[child]!
      i = child
    }
    this.rows[i] = last
    return next
  }
}

export function schedulePlan(graph: PlanGraph, capacities: PlanCapacity[], locked: string[]) {
  const cycle = findCycle(graph.edges)
  const changes: DatedIssue[] = [],
    skipped: PlanWarning[] = []
  if (cycle.length) return { cycle, changes, skipped }
  const fixed = new Set(locked)
  const periods = groupPeriods(capacities)
  const remaining = new Map<string, PlanningRow>()
  const dates = new Map<string, DatedIssue>(graph.external.map((row) => [row.issue_id, row]))
  for (const row of graph.rows) {
    if (row.included && row.level >= 0 && !row.done && !fixed.has(row.issue_id)) {
      remaining.set(row.issue_id, row)
      continue
    }
    dates.set(row.issue_id, row)
    const reserved = reserveFixed(periods, row)
    if (!reserved && fixed.has(row.issue_id))
      skipped.push({ code: 'LOCKED_OUTSIDE_PERIOD', issue_id: row.issue_id })
  }
  const { before, after } = connections(graph.edges)
  const pending = new Map<string, number>(),
    failed = new Set<string>()
  const ready = new Ready()
  for (const [id, row] of remaining) {
    const count = (before.get(id) ?? []).filter((x) => remaining.has(x)).length
    if (count) pending.set(id, count)
    else ready.push(row)
  }

  function assign(row: PlanningRow): PlanWarning['code'] | undefined {
    if (row.missing_before || row.missing_after) return 'INCOMPLETE'
    if (!row.team_id || !row.team_ids.includes(row.team_id)) return 'NO_TEAM'
    let lower = '',
      upper = '\uffff'
    for (const id of before.get(row.issue_id) ?? []) {
      if (failed.has(id)) return 'DEPENDENCY_SKIPPED'
      const date = dates.get(id)?.due_date
      if (!date) return 'NO_PREDECESSOR_DATE'
      if (date > lower) lower = date
    }
    for (const id of after.get(row.issue_id) ?? []) {
      if (remaining.has(id)) continue
      const start = dates.get(id)?.start_date
      if (!start) return 'NO_SUCCESSOR_DATE'
      if (start < upper) upper = start
    }
    const slots = teamPeriods(periods, row)
    if (
      (!slots.length && row.points === null && row.seconds === null) ||
      (slots.length && slots.every((slot) => estimate(slot, row) === null))
    )
      return 'NO_ESTIMATE'
    for (const slot of slots) {
      const amount = estimate(slot, row)
      if (
        amount === null ||
        slot.no_resource ||
        slot.period_start <= lower ||
        slot.period_end >= upper ||
        sumEstimates(slot.used, amount) > slot.capacity
      )
        continue
      reserve(slot, row)
      const issue = { issue_id: row.issue_id, start_date: slot.period_start, due_date: slot.period_end }
      dates.set(row.issue_id, issue)
      changes.push(issue)
      return
    }
    return 'NO_CAPACITY'
  }
  for (let row = ready.pop(); row; row = ready.pop()) {
    const code = assign(row)
    if (code) {
      skipped.push({ code, issue_id: row.issue_id })
      failed.add(row.issue_id)
    }
    for (const id of after.get(row.issue_id) ?? []) {
      const count = pending.get(id)
      if (!count) continue
      if (count === 1) ready.push(remaining.get(id)!)
      pending.set(id, count - 1)
    }
  }
  return { cycle, changes, skipped }
}
