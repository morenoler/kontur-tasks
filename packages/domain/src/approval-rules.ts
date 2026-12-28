import type {} from '../../db/src/approval-schema.js'
import { isDeepStrictEqual } from 'node:util'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { WorkflowGraph, Validation } from '../../contracts/src/workflows.js'
import type { Scope } from './workflow-model.js'

function outcomes(graph: WorkflowGraph, status: string) {
  const rule = graph.states.find((s) => s.status_id === status)?.approval
  if (!rule) return
  const arcs = graph.transitions.filter((a) => a.from_status_id === status)
  return {
    approve: rule.approve,
    reject: rule.reject,
    arcs: arcs
      .map(({ code, to_status_id, form, actions, conditions }) => ({
        code,
        to_status_id,
        form,
        actions,
        conditions,
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
  }
}

export async function validateApprovals(
  tx: Tx,
  scope: Scope,
  before: WorkflowGraph,
  graph: WorkflowGraph,
  resolutions: Set<string>,
  errors: Validation['errors'],
) {
  const voters = new Set<string>()
  const error = (field: string, code: string) => errors.push({ field, code })
  for (const [i, state] of graph.states.entries()) {
    const rule = state.approval
    if (!rule) continue
    const path = 'states.' + i + '.approval'
    const arcs = graph.transitions.filter((a) => a.from_status_id === state.status_id)
    const codes = new Set([rule.approve.code, rule.reject.code, ...rule.cancel])
    if (codes.size !== rule.cancel.length + 2 || [...codes].some((c) => !arcs.some((a) => a.code === c)))
      error(path, 'APPROVAL_OUTCOMES')
    if (arcs.some((a) => !codes.has(a.code))) error(path, 'APPROVAL_EXIT')
    for (const target of [rule.approve, rule.reject]) {
      const arc = arcs.find((a) => a.code === target.code)
      if (!arc) continue
      if (arc.form.resolution_id?.required) {
        if (!target.resolution_id || !resolutions.has(target.resolution_id))
          error(path, 'RESOLUTION_REQUIRED')
      } else if (target.resolution_id) error(path, 'RESOLUTION_FORBIDDEN')
      // Only the two declared transitions and completion are delegated.
      // There is no general issue editing or assignment grant for a service vote.
      if (
        arc.actions.items.some((a) => a.op === 'assign' || a.op === 'flag') ||
        arc.conditions.all.some((c) => c.op === 'permission' && !decisionPermissions.includes(c.action))
      )
        error(path, 'APPROVAL_ACTION')
      const sources = new Set(
        arc.actions.items.flatMap((a) => (a.op === 'set' && a.value !== null ? [a.field_id] : [])),
      )
      if (arc.form.fields?.some((f) => f.required && !sources.has(f.id))) error(path, 'MISSING_SOURCE')
    }
    for (const user of rule.voters) voters.add(user.toLowerCase())
  }
  if (voters.size) {
    const valid = await tx
      .selectFrom('project_access')
      .select('user_id')
      .where('project_id', 'in', scope.targets)
      .where('role', '!=', 'guest')
      .where('user_id', 'in', [...voters])
      .groupBy('user_id')
      .having(sql<number>`count(distinct project_id)`, '=', scope.targets.length)
      .execute()
    for (const v of valid) voters.delete(v.user_id)
    if (voters.size) {
      const projects = await tx
        .selectFrom('projects')
        .select('kind')
        .where('id', 'in', scope.targets)
        .execute()
      if (projects.length && projects.every((p) => p.kind === 'SERVICE')) {
        const available = await tx
          .selectFrom('customer_profiles as c')
          .innerJoin('portals as p', 'p.brand_id', 'c.brand_id')
          .innerJoin('brand_routes as r', 'r.brand_id', 'p.brand_id')
          .innerJoin('memberships as m', 'm.user_id', 'c.user_id')
          .innerJoin('users as u', 'u.id', 'c.user_id')
          .select('c.user_id')
          .where('r.project_id', 'in', scope.targets)
          .where('c.user_id', 'in', [...voters])
          .where('c.active', '=', true)
          .where('p.enabled', '=', true)
          .where('m.state', '=', 'ACTIVE')
          .where('m.role', '!=', 'guest')
          .where('u.state', '=', 'ACTIVE')
          .where('u.email_verified_at', 'is not', null)
          .groupBy('c.user_id')
          .having(sql<number>`count(distinct r.project_id)`, '=', scope.targets.length)
          .execute()
        for (const v of available) voters.delete(v.user_id)
      }
    }
    for (const [i, s] of graph.states.entries())
      if (s.approval?.voters.some((id) => voters.has(id.toLowerCase())))
        error('states.' + i + '.approval.voters', 'VOTER_UNAVAILABLE')
  }
  // Re-publishing may change the *next* electorate or quorum. Do not let
  // removal, redirection or weakening replace an outcome during an open round.
  const changed = before.states
    .filter(
      (s) => s.approval && !isDeepStrictEqual(outcomes(before, s.status_id), outcomes(graph, s.status_id)),
    )
    .map((s) => s.status_id)
  if (changed.length) {
    const active = await tx
      .selectFrom('approvals as a')
      .innerJoin('issues as i', 'i.id', 'a.issue_id')
      .select('a.id')
      .where('a.state', '=', 'OPEN')
      .where('i.project_id', 'in', scope.targets)
      .where('i.status_id', 'in', changed)
      .executeTakeFirst()
    if (active) error('states', 'OPEN_APPROVAL')
  }
}

export const decisionPermissions = ['issue.transition', 'issue.resolve', 'issue.close']

export async function installApprovalRules(
  tx: Tx,
  tenant_id: string,
  workflow_version_id: string,
  graph: WorkflowGraph,
  arcs: { id: string; from_status_id: string; code: string }[],
) {
  const indexed = new Map(arcs.map((a) => [a.from_status_id + ':' + a.code, a.id]))
  const rules = graph.states.flatMap(({ status_id, approval }) => {
    if (!approval) return []
    const id = (code: string) => indexed.get(status_id + ':' + code)!
    const { voters, policy, approve, reject, cancel } = approval
    return [
      {
        tenant_id,
        workflow_version_id,
        status_id,
        policy,
        quorum: approval.quorum ?? voters.length,
        voters_source: voters,
        approve_transition_id: id(approve.code),
        reject_transition_id: id(reject.code),
        approve_resolution_id: approve.resolution_id ?? null,
        reject_resolution_id: reject.resolution_id ?? null,
        cancel_transition_ids: cancel.map(id),
      },
    ]
  })
  if (rules.length) await tx.insertInto('approval_rules').values(rules).execute()
}
