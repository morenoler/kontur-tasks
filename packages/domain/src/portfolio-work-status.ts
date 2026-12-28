import type { Tx } from '../../db/src/index.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { Context } from './context.js'
import { invalid } from './errors.js'
import { listTransitions, transitionIssue } from './transitions.js'

type Step = { id: string; from_status_id: string; to_status_id: string; category: string }
// A route is only a proposal. Each edge must be available to the actor at the
// moment it is taken. Approvals and intermediate resolutions require a person.
function route(edges: Step[], start: string, goal: string, guarded: Set<string>) {
  const queue = [{ id: start, path: [] as Step[] }]
  const seen = new Set([start])
  for (const item of queue) {
    if (guarded.has(item.id)) continue
    for (const edge of edges) {
      if (edge.from_status_id !== item.id || seen.has(edge.to_status_id)) continue
      const path = [...item.path, edge]
      if (edge.to_status_id === goal) return path
      if (edge.category === 'DONE') continue
      seen.add(edge.to_status_id)
      queue.push({ id: edge.to_status_id, path })
    }
  }
  invalid('status', 'TRANSITION_REQUIRED')
}

export async function moveWork(
  tx: Tx,
  ctx: Context,
  issue: IssueDetail,
  workflow: string,
  target: string,
  resolution?: string,
) {
  const path: string[] = []
  const steps: string[] = []
  if (issue.status_id === target) return { issue, path, steps }
  const edges = await tx
    .selectFrom('transitions as tr')
    .innerJoin('statuses as s', 's.id', 'tr.to_status_id')
    .where('tr.workflow_version_id', '=', workflow)
    .where('s.active', '=', true)
    .orderBy('tr.position')
    .orderBy('tr.id')
    .select(['tr.id', 'tr.from_status_id', 'tr.to_status_id', 's.category'])
    .execute()
  const approvals = await tx
    .selectFrom('approval_rules')
    .where('workflow_version_id', '=', workflow)
    .select('status_id')
    .execute()
  const guarded = new Set(approvals.map((r) => r.status_id))
  for (const edge of route(edges, issue.status_id, target, guarded)) {
    const transitions = await listTransitions(tx, ctx, issue.id)
    const next = transitions.data.find((t) => t.id === edge.id)
    if (!next) invalid('status', 'TRANSITION_REQUIRED')
    const required = next.fields.resolution_id?.required
    if (required && !resolution) invalid('resolution_id', 'RESOLUTION_REQUIRED')
    const fields = required ? { resolution_id: resolution } : {}
    issue = await transitionIssue(tx, ctx, issue.id, { transition_id: next.id, fields }, issue.version)
    steps.push(next.id)
    path.push(next.to_status.name)
  }
  return { issue, path, steps }
}
