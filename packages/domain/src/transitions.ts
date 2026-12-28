import { managedOpsType } from './ops-scheme.js'
import { validateCustom, saveCustom } from './issue-fields.js'
import type { ApiFieldError } from '../../contracts/src/client.js'
import { createComment } from './comments.js'
import type { z } from 'zod'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Transition } from '../../contracts/src/types.js'
import type { changeStatus } from '../../contracts/src/issues.js'
import { evaluator } from './workflow-execution.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { getIssue } from './issue-read.js'
import { issueVisible, requireIssue } from './permissions.js'
import { gate, cancelRound, startApprovals, recordDecision } from './approval-rounds.js'
import { serviceStatusChanged } from './service-sla.js'
import { decisionPermissions } from './approval-rules.js'
import { audit } from './audit.js'
import { lockIssue, recordIssueChange } from './issues.js'

export type TransitionCommand = z.infer<typeof changeStatus>

function targets(tx: Tx) {
  return tx
    .selectFrom('transitions as tr')
    .innerJoin('workflow_versions as w', 'w.id', 'tr.workflow_version_id')
    .innerJoin('statuses as target', 'target.id', 'tr.to_status_id')
    .innerJoin('statuses as source', 'source.id', 'tr.from_status_id')
    .select([
      'tr.id',
      'tr.code',
      'tr.name',
      'tr.name_en',
      'tr.from_status_id',
      'tr.workflow_version_id',
      'tr.conditions',
      'tr.actions',
      'tr.form',
      'w.state',
      'source.code as from_code',
      'source.category as from_category',
      sql<
        Transition['to_status']
      >`jsonb_build_object('id',target.id,'name',target.name,'name_en',target.name_en,'code',target.code,'category',target.category)`.as(
        'to_status',
      ),
    ])
    .where('target.active', '=', true)
}
const resolutions = (tx: Tx) =>
  tx
    .selectFrom('resolutions')
    .select(['id', 'code', 'name', 'name_en'])
    .where('active', '=', true)
    .orderBy('position')
export async function listTransitions(tx: Tx, ctx: Context, id: string) {
  const grant = await requireIssue(tx, ctx, id)
  const data: Transition[] = []
  if (grant.permissions.includes('issue.transition') && !(await managedOpsType(tx, grant.type_id))) {
    const issue = await tx
      .selectFrom('issues as i')
      .selectAll('i')
      .where('i.id', '=', id)
      .where(issueVisible(ctx))
      .executeTakeFirst()
    if (!issue) throw new Problem('NOT_FOUND')
    const approval = await gate(tx, issue)
    const evaluate = await evaluator(tx, ctx, issue, grant)
    const rows = await targets(tx)
      .innerJoin('issues as i', (j) =>
        j
          .onRef('i.status_id', '=', 'tr.from_status_id')
          .onRef('i.workflow_version_id', '=', 'tr.workflow_version_id'),
      )
      .where('i.id', '=', id)
      .where('w.state', '=', 'PUBLISHED')
      .orderBy('tr.position')
      .execute()
    const options = rows.some((r) => r.to_status.category === 'DONE') ? await resolutions(tx).execute() : []
    for (const row of rows) {
      const { id, code, name, name_en, to_status, workflow_version_id } = row
      if (approval && (!approval.approval_id || !approval.cancel_transition_ids.includes(row.id))) continue
      const rule = await evaluate(row)
      if (!rule) continue
      data.push({
        id,
        code,
        name,
        name_en,
        to_status,
        workflow_version_id,
        ...(rule.assignCurrent && { assign_current: true }),
        fields: {
          ...(rule.custom.length && { custom_fields: rule.custom }),
          ...(to_status.category === 'DONE' && {
            resolution_id: { required: rule.enteringDone, options: rule.enteringDone ? options : [] },
          }),
        },
      })
    }
  }
  return { data, has_more: false, next_cursor: null }
}

export async function transitionIssue(
  tx: Tx,
  ctx: Context,
  id: string,
  command: TransitionCommand,
  version?: number,
) {
  // Lock the project exclusively before checking a cross-issue predicate.
  // The immutable transition id is revalidated after acquiring the locks.
  const dependsOnChildren = await tx
    .selectFrom('transitions')
    .select('id')
    .where('id', '=', command.transition_id)
    .where(sql<boolean>`conditions @> '{"all":[{"op":"children_done"}]}'::jsonb`)
    .executeTakeFirst()
  const { row, grant } = await lockIssue(tx, ctx, id, 'issue.transition', version, !!dependsOnChildren)
  await perform(tx, ctx, row, grant, command)
  return getIssue(tx, ctx, { id })
}

type Locked = Awaited<ReturnType<typeof lockIssue>>
// The caller cannot supply an arc, fields, service identity or resolution.
// Recompute the outcome from the locked electorate and the current rule.
export async function finishVote(tx: Tx, ctx: Context, locked: Locked, approval_id: string) {
  const { row, grant } = locked
  const rule = await gate(tx, row)
  if (!rule || rule.approval_id !== approval_id) throw new Problem('CONFLICT')
  const voters = await tx
    .selectFrom('approval_voters as v')
    .innerJoin('approvals as a', 'a.id', 'v.approval_id')
    .select(['v.decision', 'v.user_id', 'a.quorum'])
    .where('v.approval_id', '=', approval_id)
    .execute()
  const vote = voters.find((v) => v.user_id === ctx.user_id)
  if (!vote?.decision) throw new Problem('FORBIDDEN')
  const approved = vote.decision === 'APPROVE'
  const complete = !approved || voters.filter((v) => v.decision === 'APPROVE').length >= vote.quorum
  await recordDecision(tx, ctx, approval_id, complete ? (approved ? 'APPROVED' : 'REJECTED') : 'OPEN')
  if (!complete) return Number(row.version)
  const transition_id = approved ? rule.approve_transition_id : rule.reject_transition_id
  const resolution_id = approved ? rule.approve_resolution_id : rule.reject_resolution_id
  const executor = 'approval:' + approval_id
  // Keep personal rights out of the automatic transition. Ordinary guards
  // still inspect the triggering voter and the same issue under lock.
  const result = await perform(
    tx,
    ctx,
    row,
    { ...grant, permissions: decisionPermissions },
    { transition_id, fields: resolution_id ? { resolution_id } : {} },
    executor,
  )
  await audit(tx, ctx, {
    action: 'approval.transitioned',
    target_type: 'approval',
    target_id: approval_id,
    changes: { executor, transition_id, issue_id: row.id, voter_id: ctx.user_id, decision: vote.decision },
  })
  return result
}

async function prepareTransition(
  tx: Tx,
  ctx: Context,
  row: Locked['row'],
  grant: Locked['grant'],
  command: TransitionCommand,
  executor?: string,
) {
  const id = row.id
  if (!executor && (await managedOpsType(tx, row.type_id))) throw new Problem('FORBIDDEN')
  const tr = await targets(tx).where('tr.id', '=', command.transition_id).executeTakeFirst()
  if (!tr || tr.state !== 'PUBLISHED' || tr.workflow_version_id !== row.workflow_version_id)
    throw new Problem('WORKFLOW_CHANGED')
  if (tr.from_status_id !== row.status_id) throw new Problem('CONFLICT')
  const round = !executor ? await gate(tx, row) : undefined
  if (round && (!round.approval_id || !round.cancel_transition_ids.includes(tr.id)))
    throw new Problem('FORBIDDEN')
  if (command.comment && !grant.permissions.includes('comment.shared')) throw new Problem('FORBIDDEN')
  const evaluate = await evaluator(tx, ctx, row, grant)
  const rule = await evaluate(tr)
  if (!rule) throw new Problem('FORBIDDEN')
  const done = tr.to_status.category === 'DONE'
  const resolution_id = rule.enteringDone
    ? (command.fields.resolution_id ?? null)
    : done
      ? row.resolution_id
      : null
  const errors: ApiFieldError[] = []
  const field = 'fields.resolution_id'
  if (rule.enteringDone) {
    if (!resolution_id) errors.push({ field, code: 'REQUIRED' })
    else if (!(await resolutions(tx).where('id', '=', resolution_id).executeTakeFirst()))
      errors.push({ field, code: 'UNAVAILABLE' })
  } else if (command.fields.resolution_id) errors.push({ field, code: 'NOT_ALLOWED' })
  const input = { ...command.fields.custom_fields }
  for (const field of Object.keys(input)) {
    if (!rule.custom.some((f) => f.id === field)) {
      errors.push({ field: 'custom_fields.' + field, code: 'UNAVAILABLE' })
      delete input[field]
    }
  }
  const custom = await validateCustom(
    tx,
    ctx,
    { project_id: row.project_id, type_id: row.type_id, issue_id: id },
    'TRANSITION',
    { ...input, ...rule.values },
    errors,
    rule.rules,
  )
  const assigning = row.assignee_id !== rule.assignee
  const flagging = row.flagged !== rule.flag
  const previous = {
    ...custom.before,
    status_id: row.status_id,
    resolution_id: row.resolution_id,
    resolved_at: row.resolved_at,
    ...(assigning && { assignee_id: row.assignee_id }),
    ...(flagging && { flagged: row.flagged }),
  }
  return { previous, round, tr, rule, done, resolution_id, custom, assigning, flagging }
}

export async function transitionPreview(
  tx: Tx,
  ctx: Context,
  id: string,
  command: TransitionCommand,
  version: number,
) {
  const { row, grant } = await lockIssue(tx, ctx, id, 'issue.transition', version, true)
  const { previous, tr, rule, resolution_id, custom, assigning, flagging } = await prepareTransition(
    tx,
    ctx,
    row,
    grant,
    command,
  )
  return {
    before: previous,
    after: {
      ...custom.after,
      status_id: tr.to_status.id,
      resolution_id,
      ...(assigning && { assignee_id: rule.assignee }),
      ...(flagging && { flagged: rule.flag }),
      ...(command.comment && { comment: command.comment }),
    },
  }
}

async function perform(
  tx: Tx,
  ctx: Context,
  row: Locked['row'],
  grant: Locked['grant'],
  command: TransitionCommand,
  executor?: string,
) {
  const id = row.id
  const { previous, round, tr, rule, done, resolution_id, custom, assigning, flagging } =
    await prepareTransition(tx, ctx, row, grant, command, executor)
  if (round) await cancelRound(tx, ctx, round, tr.id)
  const updated = await tx
    .updateTable('issues')
    .set({
      status_id: tr.to_status.id,
      resolution_id,
      resolved_at: done ? sql<Date>`coalesce(resolved_at, clock_timestamp())` : null,
      ...(assigning && { assignee_id: rule.assignee }),
      ...(flagging && { flagged: rule.flag }),
      updated_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version + 1`,
    })
    .where('id', '=', id)
    .returning(['id', 'version', 'status_id', 'resolved_at', 'resolution_id'])
    .executeTakeFirstOrThrow()
  await saveCustom(tx, ctx, id, custom.values)
  const next = {
    ...custom.after,
    status_id: updated.status_id,
    resolution_id,
    resolved_at: updated.resolved_at,
    ...(assigning && { assignee_id: rule.assignee }),
    ...(flagging && { flagged: rule.flag }),
  }
  const assigned = assigning && rule.assignee !== ctx.user_id ? rule.assignee : null
  const notify = rule.notify
  const delivery = !!(assigned || notify.length)
  await recordIssueChange(
    tx,
    ctx,
    updated,
    'issue.transitioned',
    previous,
    next,
    {
      from: tr.from_code,
      to: tr.to_status.code,
      resolution_id,
      ...(executor && { executor }),
      ...(delivery && { notify, assigned }),
    },
    undefined,
    delivery ? ['journal', 'workflow-notice'] : undefined,
  )
  await serviceStatusChanged(tx, ctx, id, row.status_id, updated.status_id)
  await startApprovals(tx, ctx, { issue: id })
  if (command.comment) await createComment(tx, ctx, id, { body: command.comment, visibility: 'SHARED' })
  // A voter may complete the transition without gaining access to the issue.
  return Number(updated.version)
}

export async function executeOpsTransition(tx: Tx, ctx: Context, id: string, target: string) {
  const initial = await requireIssue(tx, ctx, id, 'incident.respond')
  const { row, grant } = await lockIssue(tx, ctx, id, 'issue.transition', Number(initial.version), true)
  if (!(await managedOpsType(tx, row.type_id)) || !grant.permissions.includes('incident.respond'))
    throw new Problem('FORBIDDEN')
  const arc = await targets(tx)
    .where('tr.workflow_version_id', '=', row.workflow_version_id)
    .where('tr.from_status_id', '=', row.status_id)
    .where('target.code', '=', target)
    .executeTakeFirst()
  if (!arc) throw new Problem('CONFLICT')
  const fields =
    arc.to_status.category === 'DONE'
      ? { resolution_id: (await resolutions(tx).executeTakeFirstOrThrow()).id }
      : {}
  await perform(tx, ctx, row, grant, { transition_id: arc.id, fields }, 'ops:' + target)
}
