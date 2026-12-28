import type { PlanAllocation } from '../../../packages/contracts/src/plans.js'
import { baseWeekSeconds } from '../../../packages/contracts/src/plan-options.js'

type Item = { allocation: PlanAllocation; count: number }
type Week = {
  id: string
  user_id: string
  week_start: string
  before: number
  after: number
  overload: boolean
  added: Item[]
  removed: Item[]
}

// There is no unique row ID. Compare multisets, including the amount, so
// identical duplicates and reassignments with equal totals remain distinct.
export function reviewAllocations(existing: PlanAllocation[], replacement: PlanAllocation[]) {
  const weeks = new Map<string, Week>()
  const entries = new Map<string, { week: Week; allocation: PlanAllocation; delta: number }>()
  function record(allocation: PlanAllocation, side: 'before' | 'after') {
    const { week_start, user_id, kind, issue_id, seconds } = allocation
    const id = week_start + '/' + user_id
    let week = weeks.get(id)
    if (!week) {
      week = { id, user_id, week_start, before: 0, after: 0, overload: false, added: [], removed: [] }
      weeks.set(id, week)
    }
    week[side] += seconds
    const key = [id, kind, issue_id, seconds].join('/')
    const entry = entries.get(key) ?? { week, allocation, delta: 0 }
    entry.delta += side === 'before' ? -1 : 1
    entries.set(key, entry)
  }
  for (const row of existing) record(row, 'before')
  for (const row of replacement) record(row, 'after')
  let removed = 0,
    added = 0
  for (const { week, allocation, delta } of entries.values()) {
    if (delta < 0) {
      week.removed.push({ allocation, count: -delta })
      removed -= delta
    } else if (delta > 0) {
      week.added.push({ allocation, count: delta })
      added += delta
    }
  }
  const affected = [...weeks.values()].filter((week) => week.removed.length || week.added.length)
  let overloads = 0
  for (const week of affected) {
    week.overload = week.after > baseWeekSeconds
    if (week.overload) overloads++
  }
  affected.sort((a, b) => Number(b.overload) - Number(a.overload) || a.id.localeCompare(b.id))
  return {
    affected,
    added,
    removed,
    overloads,
    unchanged: existing.length - removed,
    before: existing.reduce((sum, a) => sum + a.seconds, 0),
    after: replacement.reduce((sum, a) => sum + a.seconds, 0),
  }
}

export type AllocationReview = ReturnType<typeof reviewAllocations>
