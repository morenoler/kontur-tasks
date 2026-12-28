import { blockedApprovals } from './approval-rounds.js'
import { sql, type Selectable } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type { Transition } from '../../contracts/src/types.js'
import { actions, conditions } from '../../contracts/src/workflow-rules.js'
import { arcForm } from '../../contracts/src/workflows.js'
import type { Context } from './context.js'
import { canAssign, issueVisible, type requireIssue } from './permissions.js'
import { fieldRules } from './issue-fields.js'
import { planFields, systemField } from './workflow-fields.js'

type Arc = {
  conditions: unknown
  actions: unknown
  form: unknown
  from_category: string
  to_status: Transition['to_status']
}

type Issue = Selectable<DB['issues']>
type Grant = Awaited<ReturnType<typeof requireIssue>>

// Scoped to a single issue and request. Expensive guards are shared between
// outgoing arcs, never between two calls or different principals.
export async function evaluator(tx: Tx, ctx: Context, row: Issue, grant: Grant) {
  const { permissions, roles } = grant
  const blocked = await blockedApprovals(tx, ctx, row)
  const fields = await fieldRules(
    tx,
    ctx,
    { project_id: row.project_id, type_id: row.type_id, issue_id: row.id },
    'TRANSITION',
  )
  let complete: boolean | undefined
  let assignReporter: boolean | undefined
  return async (arc: Arc) => {
    if (!permissions.includes('issue.transition') || blocked.has(arc.to_status.id)) return
    const enteringDone = arc.to_status.category === 'DONE' && arc.from_category !== 'DONE'
    if (enteringDone && !permissions.includes('issue.resolve')) return
    const checks = conditions.safeParse(arc.conditions)
    const effects = actions.safeParse(arc.actions)
    const form = arcForm.safeParse(arc.form)
    if (!checks.success || !effects.success || !form.success) return
    const plan = planFields(fields, { conditions: checks.data, actions: effects.data, form: form.data })
    if (plan.errors.length) return
    for (const c of checks.data.all) {
      switch (c.op) {
        case 'permission':
          if (!permissions.includes(c.action)) return
          break
        case 'role':
          if (!roles.includes(c.role)) return
          break
        case 'assigned_to_me':
          if (row.assignee_id !== ctx.user_id) return
          break
        case 'has_field': {
          const value = systemField(c.field) ? row[c.field] : fields.find((f) => f.id === c.field)?.value
          if (value == null || (typeof value === 'string' && !value.trim())) return
          break
        }
        case 'children_done': {
          // Hidden children must also block the operation. Never return their
          // identifiers, counts or contents to the caller.
          complete ??= !(await tx
            .selectFrom('issues as child')
            .innerJoin('statuses as s', 's.id', 'child.status_id')
            .select('child.id')
            .where('child.parent_id', '=', row.id)
            .where('child.deleted_at', 'is', null)
            .where('s.category', '!=', 'DONE')
            .executeTakeFirst())
          if (!complete) return
          break
        }
      }
    }
    let assignee = row.assignee_id
    let flag = row.flagged
    let assignCurrent = false
    for (const a of effects.data.items) {
      if (a.op === 'flag') {
        if (!permissions.includes('issue.edit')) return
        flag = a.value
      }
      if (a.op === 'assign') {
        if (!permissions.includes('issue.assign')) return
        assignCurrent = a.to === 'current'
        if (assignCurrent) {
          if (!permissions.includes('issue.assignable')) return
          assignee = ctx.user_id
        } else {
          assignReporter ??=
            (await canAssign(tx, ctx, row.project_id, row.reporter_id, row.security_level_id)) &&
            !!(await tx
              .selectFrom('issues as i')
              .select('i.id')
              .where('i.id', '=', row.id)
              .where(issueVisible(ctx, 'i', true, sql`${row.reporter_id}::uuid`))
              .executeTakeFirst())
          if (!assignReporter) return
          assignee = row.reporter_id
        }
      }
    }
    const recipients = { reporter: row.reporter_id, creator: row.creator_id, assignee }
    const notify = new Set<string>()
    for (const a of effects.data.items)
      if (a.op === 'notify') {
        const recipient = recipients[a.to]
        if (recipient && recipient !== ctx.user_id) notify.add(recipient)
      }
    return { enteringDone, assignee, flag, assignCurrent, notify: [...notify], ...plan }
  }
}
