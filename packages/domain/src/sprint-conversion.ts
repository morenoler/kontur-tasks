import type { Tx } from '../../db/src/index.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { ConvertInput } from '../../contracts/src/issues.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { authorizeSprint } from './sprint-lock.js'
import { changeMembers } from './sprint-members.js'

type Placement = NonNullable<ConvertInput['sprint_placement']>

export async function conversionPlacement(
  tx: Tx,
  ctx: Context,
  issue: IssueDetail,
  level: number,
  parent: string | null,
) {
  const previous = issue.type.level === -1 ? issue.parent_id : issue.id
  const next = level === -1 ? parent : issue.id
  const actions: Placement[] = []
  if (previous === next && issue.type.level === level) return { actions }
  const ids = [...new Set([previous, next].filter((id): id is string => !!id))]
  const active = await tx
    .selectFrom('sprint_memberships as m')
    .innerJoin('sprints as s', 'm.sprint_id', 's.id')
    .where('m.issue_id', 'in', ids)
    .where('m.left_at', 'is', null)
    .select(['m.issue_id', 's.id', 's.version'])
    .execute()
  const from = active.find((m) => m.issue_id === previous)
  const to = level === -1 ? active.find((m) => m.issue_id === next) : undefined
  const remove = !!from && issue.type.level === 0 && level !== 0
  if (remove) await authorizeSprint(tx, ctx, from.id, undefined, [issue.id])
  if (from || to) {
    if (level === -1) actions.push('INHERIT')
    else if (level === 0) {
      actions.push('BACKLOG')
      if (from && issue.status.category !== 'DONE') {
        try {
          await authorizeSprint(tx, ctx, from.id, undefined, [issue.id])
          actions.push('SAME')
        } catch (error) {
          if (!(error instanceof Problem && [403, 404].includes(error.status))) throw error
        }
      }
    } else actions.push('REMOVE')
  }
  // Only placement choices are public. Bind hidden ids and revisions to the
  // preview signature without exposing a private board or a sprint name.
  return { actions, from, to, remove }
}

export async function confirmPlacement(
  tx: Tx,
  ctx: Context,
  id: string,
  plan: Awaited<ReturnType<typeof conversionPlacement>>,
  placement?: Placement,
) {
  if (plan.actions.length ? !placement || !plan.actions.includes(placement) : !!placement)
    invalid('sprint_placement', 'CONFIRM_PLACEMENT')
  const { from } = plan
  if (from && plan.remove)
    await changeMembers(tx, ctx, from.id, { add_ids: [], remove_ids: [id] }, Number(from.version))
  return async () => {
    if (from && placement === 'SAME')
      await changeMembers(tx, ctx, from.id, { add_ids: [id], remove_ids: [] }, Number(from.version))
  }
}
