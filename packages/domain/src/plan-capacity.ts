import type { PlanCapacity, PlanOptions, PlanWarning, TeamLoad } from '../../contracts/src/plan-model.js'
import { invalid } from './errors.js'
import type { PlanningRow } from './plan-graph.js'

export type Horizon = { start_date: string; end_date: string; timezone: string }
export const isMonday = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay() === 1
export const weekEnd = (date: string) => new Date(Date.parse(date) + 6 * 86400000).toISOString().slice(0, 10)
export function calendar(timezone: string) {
  try {
    const fmt = new Intl.DateTimeFormat('sv-SE', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    return (at: string) => fmt.format(new Date(at))
  } catch {
    invalid('timezone')
  }
}
function checkDateRange(plan: Horizon, start: string, end: string, field: string) {
  if (start > end || start < plan.start_date || end > plan.end_date) invalid(field, 'OUTSIDE_PLAN')
}
export function checkHorizon(plan: Horizon) {
  calendar(plan.timezone)
  checkDateRange(plan, plan.start_date, plan.end_date, 'end_date')
}
export function checkPeriods(
  plan: Horizon,
  periods: PlanCapacity[],
  options: Pick<PlanOptions, 'teams' | 'boards' | 'sprints'>,
) {
  const day = calendar(plan.timezone)
  const teams = new Map(options.teams.map((t) => [t.id, t.board_id]))
  const boards = new Map(options.boards.map((b) => [b.id, b.kind]))
  const sprints = new Map(options.sprints.map((s) => [s.id, s]))
  const latest = new Map<string, string>()
  const ordered = periods
    .map((period, index) => ({ period, field: 'capacities.' + (index + 1) }))
    .sort((a, b) => a.period.period_start.localeCompare(b.period.period_start))
  for (const { period, field } of ordered) {
    const { board_id, team_id, period_start: start, period_end: end, unit, sprint_id, capacity } = period
    if (teams.get(team_id) !== board_id) invalid(field, 'TEAM_BOARD_REQUIRED')
    checkDateRange(plan, start, end, field)
    if ((latest.get(team_id) ?? '') >= start) invalid(field, 'PERIOD_OVERLAP')
    latest.set(team_id, end)
    if (unit === 'SECONDS' && !Number.isSafeInteger(capacity)) invalid(field, 'WHOLE_SECONDS')
    const kind = boards.get(board_id)
    if (kind === 'KANBAN') {
      if (!isMonday(start) || weekEnd(start) !== end || unit !== 'SECONDS' || sprint_id)
        invalid(field, 'KANBAN_WEEK')
    } else if (kind === 'SCRUM') {
      const sprint = sprint_id ? sprints.get(sprint_id) : undefined
      if (
        !sprint ||
        sprint.board_id !== board_id ||
        day(sprint.starts_at) !== start ||
        day(sprint.ends_at) !== end
      )
        invalid(field, 'SPRINT_PERIOD')
    } else invalid(field, 'UNSUPPORTED_BOARD')
  }
}

export function groupPeriods(periods: PlanCapacity[]) {
  const groups = new Map<string, TeamLoad[]>()
  for (const period of [...periods].sort(
    (a, b) => a.period_start.localeCompare(b.period_start) || a.team_id.localeCompare(b.team_id),
  )) {
    const items = groups.get(period.team_id) ?? []
    items.push({
      ...period,
      issue_ids: [],
      used: 0,
      ratio: period.capacity === 0 ? null : 0,
      no_resource: period.capacity === 0,
      unestimated: 0,
    })
    groups.set(period.team_id, items)
  }
  return groups
}
export function teamPeriods(groups: Map<string, TeamLoad[]>, row: PlanningRow) {
  if (!row.team_id || !row.team_ids.includes(row.team_id)) return []
  return groups.get(row.team_id) ?? []
}
export const estimate = (period: PlanCapacity, row: PlanningRow) =>
  period.unit === 'POINTS' ? row.points : row.seconds
// Hundredths of a point are integral. Avoid rounding 0.1+0.2 above a 0.3 limit.
export const sumEstimates = (a: number, b: number) => (Math.round(a * 100) + Math.round(b * 100)) / 100
export function reserve(period: TeamLoad, row: PlanningRow) {
  period.issue_ids.push(row.issue_id)
  const value = estimate(period, row)
  if (value === null) period.unestimated++
  else period.used = sumEstimates(period.used, value)
  period.ratio = period.capacity > 0 ? period.used / period.capacity : null
}
export function reserveFixed(groups: Map<string, TeamLoad[]>, row: PlanningRow) {
  if (!row.included || row.level < 0) return false
  let reserved = false
  const start = row.start_date ?? row.due_date,
    end = row.due_date ?? row.start_date
  for (const slot of teamPeriods(groups, row)) {
    if (
      start && end
        ? start <= slot.period_end && end >= slot.period_start
        : slot.sprint_id && row.sprint_ids.includes(slot.sprint_id)
    ) {
      reserve(slot, row)
      reserved = true
    }
  }
  return reserved
}
export function teamLoads(periods: PlanCapacity[], rows: PlanningRow[]) {
  const groups = groupPeriods(periods)
  for (const row of rows) reserveFixed(groups, row)
  const loads = [...groups.values()].flat()
  const warnings: PlanWarning[] = []
  for (const { period_start, team_id, ratio, issue_ids } of loads) {
    if (ratio === null || ratio > 1)
      warnings.push({ code: ratio === null ? 'NO_CAPACITY' : 'TEAM_OVERLOAD', team_id, period_start })
    issue_ids.sort()
  }
  return { loads, warnings }
}
