import { screenFields, validateCustom, saveCustom } from './issue-fields.js'
import type { ApiFieldError } from '../../contracts/src/client.js'
import { createComment } from './comments.js'
import type { z } from 'zod'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Transition } from '../../contracts/src/types.js'
import type { changeStatus } from '../../contracts/src/issues.js'
import { actions, conditions } from '../../contracts/src/workflow-rules.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { getIssue } from './issue-read.js'
import { requireIssue } from './permissions.js'
import { lockIssue, recordIssueChange } from './issues.js'

type TransitionCommand = z.infer<typeof changeStatus>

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
type Arc = {
  conditions: unknown
  actions: unknown
  from_category: string
  to_status: Transition['to_status']
}

function evaluate(permissions: string[], arc: Arc) {
  if (!permissions.includes('issue.transition')) return
  const checks = conditions.safeParse(arc.conditions)
  const effects = actions.safeParse(arc.actions)
  if (!checks.success || !effects.success || !checks.data.all.every((c) => permissions.includes(c.action)))
    return
  const enteringDone = arc.to_status.category === 'DONE' && arc.from_category !== 'DONE'
  if (enteringDone && !permissions.includes('issue.resolve')) return
  const assign = effects.data.items.some((a) => a.op === 'assign')
  // The caller already passed the task security level and inherited parent
  // visibility. The two remaining checks cover acting and receiving.
  if (assign && (!permissions.includes('issue.assign') || !permissions.includes('issue.assignable'))) return
  return { assign, enteringDone }
}
export async function listTransitions(tx: Tx, ctx: Context, id: string) {
  const { permissions, project_id, type_id } = await requireIssue(tx, ctx, id)
  const data: Transition[] = []
  if (permissions.includes('issue.transition')) {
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
    const custom = await screenFields(tx, ctx, { project_id, type_id, issue_id: id }, 'TRANSITION')
    for (const row of rows) {
      const { id, code, name, name_en, to_status, workflow_version_id } = row
      const rule = evaluate(permissions, row)
      if (!rule) continue
      data.push({
        id,
        code,
        name,
        name_en,
        to_status,
        workflow_version_id,
        ...(rule.assign && { assign_current: true }),
        fields: {
          ...(custom.length && { custom_fields: custom }),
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
  const { row, grant } = await lockIssue(tx, ctx, id, 'issue.transition', version)
  const tr = await targets(tx).where('tr.id', '=', command.transition_id).executeTakeFirst()
  if (!tr || tr.state !== 'PUBLISHED' || tr.workflow_version_id !== row.workflow_version_id)
    throw new Problem('WORKFLOW_CHANGED')
  if (tr.from_status_id !== row.status_id) throw new Problem('CONFLICT')
  const rule = evaluate(grant.permissions, tr)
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
  const custom = await validateCustom(
    tx,
    ctx,
    { project_id: row.project_id, type_id: row.type_id, issue_id: id },
    'TRANSITION',
    command.fields.custom_fields,
    errors,
  )
  const assigning = rule.assign && row.assignee_id !== ctx.user_id
  const previous = {
    ...custom.before,
    status_id: row.status_id,
    resolution_id: row.resolution_id,
    resolved_at: row.resolved_at,
    ...(assigning && { assignee_id: row.assignee_id }),
  }
  const updated = await tx
    .updateTable('issues')
    .set({
      status_id: tr.to_status.id,
      resolution_id,
      resolved_at: done ? sql<Date>`coalesce(resolved_at, clock_timestamp())` : null,
      ...(assigning && { assignee_id: ctx.user_id }),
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
    ...(assigning && { assignee_id: ctx.user_id }),
  }
  await recordIssueChange(tx, ctx, updated, 'issue.transitioned', previous, next, {
    from: tr.from_code,
    to: tr.to_status.code,
    resolution_id,
  })
  if (command.comment) await createComment(tx, ctx, id, { body: command.comment, visibility: 'SHARED' })
  return getIssue(tx, ctx, { id })
}
