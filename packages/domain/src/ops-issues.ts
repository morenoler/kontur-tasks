import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { requireProject } from './permissions.js'
import { lockProject, prepareCreation } from './issues.js'
import { getIssue } from './issue-read.js'
import { executeOpsTransition } from './transitions.js'
import { Problem } from './errors.js'

export async function createOpsIssue(
  tx: Tx,
  ctx: Context,
  projectId: string,
  code: 'INCIDENT' | 'CHANGE' | 'PROBLEM' | 'BUG' | 'TASK',
  summary: string,
  description: string,
  action?: { assignee_id: string; due_date: string },
) {
  const project = await lockProject(tx, ctx, projectId, true)
  await requireProject(tx, ctx, projectId, 'incident.respond')
  const { permissions } = await requireProject(tx, ctx, projectId, 'issue.create')
  const type = await tx
    .selectFrom('issue_types')
    .select('id')
    .where('code', '=', code)
    .where('active', '=', true)
    .executeTakeFirst()
  if (!type) throw new Problem('CONFLICT')
  const request = { type_id: type.id, summary, ...(description && { description }), ...action }
  const prepared = await prepareCreation(tx, ctx, project, request, permissions, undefined, undefined, 'OPS')
  const id = await prepared.save!()
  return getIssue(tx, ctx, { id })
}

const destinations = {
  RESERVE: 'CHANGE_RESERVED',
  REVIEW: 'CHANGE_REVIEW',
  START: 'CHANGE_RUNNING',
  FINISH: 'CHANGE_DONE',
  ACK: 'INCIDENT_ACKNOWLEDGED',
  RECOVER: 'INCIDENT_RECOVERED',
  CLOSE: 'INCIDENT_CLOSED',
  SOLVE: 'PROBLEM_CLOSED',
} as const
export async function transitionOpsIssue(
  tx: Tx,
  ctx: Context,
  issueId: string,
  code: keyof typeof destinations,
) {
  await executeOpsTransition(tx, ctx, issueId, destinations[code])
}
