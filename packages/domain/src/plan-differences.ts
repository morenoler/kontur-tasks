import type { PlanComparison, PlanValues, PlanWarning, Scenario } from '../../contracts/src/plan-model.js'
import { canonicalJson } from './pagination.js'

export function valuesOf(row: PlanValues): PlanValues {
  const { start_date, due_date, team_id, initiative_id, included } = row
  return { start_date, due_date, team_id, initiative_id, included }
}

export function difference(base: PlanValues, row: PlanValues): Partial<PlanValues> {
  const patch: Partial<PlanValues> = {}
  for (const [key, value] of Object.entries(valuesOf(row)))
    if (base[key as keyof PlanValues] !== value) Object.assign(patch, { [key]: value })
  return patch
}

function newWarnings(a: PlanWarning[], b: PlanWarning[]) {
  const known = new Set(b.map((w) => canonicalJson(w)))
  return a.filter((w) => !known.has(canonicalJson(w)))
}
type Comparable = Pick<Scenario, 'id' | 'issues' | 'loads' | 'people' | 'warnings'>
export function comparePlans(baseline: Comparable, current: Comparable): PlanComparison {
  const previous = new Map(baseline.issues.map((row) => [row.issue_id, row]))
  const next = new Map(current.issues.map((row) => [row.issue_id, row]))
  const changes: PlanComparison['changes'] = []
  for (const issue_id of new Set([...previous.keys(), ...next.keys()])) {
    const a = previous.get(issue_id),
      b = next.get(issue_id)
    if (a && b && !Object.keys(difference(a, b)).length) continue
    const { key, summary } = b ?? a!
    changes.push({ issue_id, key, summary, before: a ? valuesOf(a) : null, after: b ? valuesOf(b) : null })
  }
  return {
    scenario_id: baseline.id,
    changes,
    loads_before: baseline.loads,
    people_before: baseline.people,
    risks_added: newWarnings(current.warnings, baseline.warnings),
    risks_removed: newWarnings(baseline.warnings, current.warnings),
  }
}
