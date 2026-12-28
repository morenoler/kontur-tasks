import type { PlanIssue, PlanWarning, Scenario } from '../../contracts/src/plan-model.js'

// All endpoints supplied here have already passed issue ACL checks. Missing
// edges are represented by a flag on the readable endpoint, never a hidden id.
export type PlanEdge = { source_id: string; target_id: string }
export type DatedIssue = Pick<PlanIssue, 'issue_id' | 'start_date' | 'due_date'>
export type PlanningRow = DatedIssue &
  Pick<PlanIssue, 'included' | 'done' | 'team_id' | 'team_ids' | 'points' | 'seconds' | 'level'> & {
    priority_order: number
    rank: string | null
    sprint_ids: string[]
    missing_before: boolean
    missing_after: boolean
  }
export type PlanGraph = { rows: PlanningRow[]; external: DatedIssue[]; edges: PlanEdge[] }

function push(index: Map<string, string[]>, key: string, value: string) {
  const values = index.get(key)
  if (values) values.push(value)
  else index.set(key, [value])
}

export function connections(edges: PlanEdge[]) {
  const before = new Map<string, string[]>(),
    after = new Map<string, string[]>()
  for (const { source_id, target_id } of edges) {
    push(before, target_id, source_id)
    push(after, source_id, target_id)
  }
  return { before, after }
}

// Iterative DFS retains the accessible path and also handles very deep plans.
export function findCycle(edges: PlanEdge[]): string[] {
  const { after } = connections(edges)
  const finished = new Set<string>()
  const open = new Map<string, number>()
  for (const id of after.keys()) {
    if (finished.has(id)) continue
    const path = [{ id, pos: 0 }]
    open.set(id, 0)
    while (path.length) {
      const current = path.at(-1)!
      const next = after.get(current.id)?.[current.pos++]
      if (!next) {
        open.delete(current.id)
        finished.add(current.id)
        path.pop()
      } else if (open.has(next)) {
        return [...path.slice(open.get(next)!).map((entry) => entry.id), next]
      } else if (!finished.has(next)) {
        open.set(next, path.length)
        path.push({ id: next, pos: 0 })
      }
    }
  }
  return []
}

export function dependencyStatus(graph: PlanGraph) {
  const dates = new Map<string, DatedIssue>(
    [...graph.rows, ...graph.external].map((row) => [row.issue_id, row]),
  )
  const dependencies: Scenario['dependencies'] = []
  const warnings: PlanWarning[] = []
  for (const row of graph.rows)
    if (row.missing_before || row.missing_after) warnings.push({ code: 'INCOMPLETE', issue_id: row.issue_id })
  for (const edge of graph.edges) {
    const from = dates.get(edge.source_id),
      to = dates.get(edge.target_id)
    if (!from || !to) continue
    const state =
      !from.due_date || !to.start_date ? 'INCOMPLETE' : from.due_date >= to.start_date ? 'VIOLATION' : 'OK'
    dependencies.push({ ...edge, state })
    if (state !== 'OK')
      warnings.push({
        code: state === 'INCOMPLETE' ? 'INCOMPLETE' : 'DEPENDENCY_VIOLATION',
        issue_id: to.issue_id,
        related_id: from.issue_id,
      })
  }
  const cycle = findCycle(dependencies)
  for (const [index, issue_id] of cycle.slice(0, -1).entries())
    warnings.push({ code: 'CYCLE', issue_id, related_id: cycle[index + 1]! })
  return { dependencies, warnings, cycle }
}

// Conflicts must block the whole selection, even on a transitive predecessor.
// An unrelated task that changed concurrently is neither overwritten nor
// included in the unit of work.
export function dependencyClosure(edges: PlanEdge[], selected: string[]) {
  const { before, after } = connections(edges)
  const affected = new Set(selected)
  for (const id of affected) {
    for (const next of before.get(id) ?? []) affected.add(next)
    for (const next of after.get(id) ?? []) affected.add(next)
  }
  return affected
}
