import { CsvError, readCsv } from '../../contracts/src/csv.js'
import { allocationHeader, baseDaySeconds, baseWeekSeconds } from '../../contracts/src/plan-options.js'
import {
  allocationInput,
  type AllocationResult,
  type PlanAllocation,
  type PlanWarning,
  type Scenario,
} from '../../contracts/src/plan-model.js'
import { isMonday, weekEnd, type Horizon } from './plan-capacity.js'

type Constraints = {
  plan: Horizon
  users: Set<string>
  issues: Set<string>
}
type Review = { allocations: PlanAllocation[]; errors: AllocationResult['errors'] }

export function previewAllocations(input: unknown[], scope: Constraints, firstRow = 1): Review {
  const allocations: PlanAllocation[] = []
  const errors: Review['errors'] = []
  for (const [index, entry] of input.entries()) {
    const row = index + firstRow
    const parsed = allocationInput.safeParse(entry)
    if (!parsed.success) {
      for (const field of new Set(parsed.error.issues.map((v) => String(v.path[0] ?? 'row'))))
        errors.push({ row, field, code: 'INVALID' })
      continue
    }
    const { user_id, week_start, issue_id, kind, seconds, percent, days } = parsed.data
    if (!scope.users.has(user_id)) errors.push({ row, field: 'user_id', code: 'USER_UNAVAILABLE' })
    if (
      (kind === 'WORK' && !issue_id) ||
      (kind === 'LEAVE' && issue_id) ||
      (issue_id && !scope.issues.has(issue_id))
    )
      errors.push({ row, field: 'issue_id', code: 'ISSUE_UNAVAILABLE' })
    if (
      !isMonday(week_start) ||
      weekEnd(week_start) < scope.plan.start_date ||
      week_start > scope.plan.end_date
    )
      errors.push({ row, field: 'week_start', code: 'PLAN_WEEK' })
    const duration =
      seconds ?? (percent !== undefined ? percent * (baseWeekSeconds / 100) : (days ?? 0) * baseDaySeconds)
    const rounded = Math.round(duration)
    if (
      [seconds, percent, days].filter((v) => v !== undefined).length !== 1 ||
      Math.abs(rounded - duration) > 1e-6 ||
      rounded > 2147483647
    )
      errors.push({ row, field: 'seconds', code: 'ONE_DURATION' })
    if (errors.at(-1)?.row !== row)
      allocations.push({ user_id, week_start, issue_id: issue_id ?? null, kind, seconds: rounded })
  }
  return { allocations, errors }
}

export function importAllocations(csv: string, scope: Constraints): Review {
  try {
    const { headers, rows } = readCsv(csv, ',')
    const fields = allocationHeader.split(',')
    if (
      headers.some((h) => !fields.includes(h)) ||
      !['user_id', 'week_start', 'kind'].every((h) => headers.includes(h)) ||
      !['seconds', 'percent', 'days'].some((h) => headers.includes(h))
    )
      throw new CsvError('INVALID_HEADER')
    const entries = rows.map((values) => {
      const result: Record<string, string | number> = {}
      for (const [i, field] of headers.entries()) {
        const value = values[i]!.trim()
        if (!value) continue
        result[field] =
          ['seconds', 'percent', 'days'].includes(field) && /^\d+(?:\.\d{1,2})?$/.test(value)
            ? Number(value)
            : value
      }
      return result
    })
    return previewAllocations(entries, scope, 2)
  } catch (error) {
    if (!(error instanceof CsvError)) throw error
    return { allocations: [], errors: [{ row: error.row + 1, field: 'csv', code: error.code }] }
  }
}

export function individualLoads(allocations: PlanAllocation[]) {
  const personMap = new Map<string, Scenario['people'][number]>()
  const workMap = new Map<string, Scenario['work'][number]>()
  for (const { user_id, week_start, kind, issue_id, seconds } of allocations) {
    const who = user_id + '/' + week_start,
      what = String(issue_id) + '/' + kind + '/' + week_start
    const person = personMap.get(who) ?? { user_id, week_start, seconds: 0, ratio: 0, overload: false }
    const work = workMap.get(what) ?? { issue_id, kind, week_start, seconds: 0 }
    person.seconds += seconds
    person.ratio = person.seconds / baseWeekSeconds
    person.overload = person.seconds > baseWeekSeconds
    work.seconds += seconds
    personMap.set(who, person)
    workMap.set(what, work)
  }
  const people = [...personMap.values()],
    work = [...workMap.values()]
  const warnings: PlanWarning[] = people
    .filter((p) => p.overload)
    .map((p) => ({ code: 'PERSON_OVERLOAD', user_id: p.user_id, period_start: p.week_start }))
  return { people, work, warnings }
}
