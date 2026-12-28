import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/comments-schema.js'
import type { Context } from './context.js'
import { emitEvent } from './events.js'
import { lockAccessibleIssue } from './issues.js'

export async function setParticipation(
  tx: Tx,
  ctx: Context,
  issue_id: string,
  action: 'issue.watch' | 'issue.vote',
  enabled: boolean,
) {
  await lockAccessibleIssue(tx, ctx, issue_id, action)
  const watch = action === 'issue.watch'
  const table = watch ? 'issue_watchers' : 'issue_votes'
  const row = enabled
    ? await tx
        .insertInto(table)
        .values({ tenant_id: ctx.tenant_id, issue_id, user_id: ctx.user_id })
        .onConflict((c) => c.columns(['tenant_id', 'issue_id', 'user_id']).doNothing())
        .returning('id')
        .executeTakeFirst()
    : await tx
        .deleteFrom(table)
        .where('tenant_id', '=', ctx.tenant_id)
        .where('issue_id', '=', issue_id)
        .where('user_id', '=', ctx.user_id)
        .returning('id')
        .executeTakeFirst()
  if (row)
    await emitEvent(tx, {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: watch ? 'issue_watch' : 'issue_vote',
      aggregate_id: row.id,
      aggregate_version: enabled ? 1 : 2,
      event_type: action + (enabled ? '_added' : '_removed'),
      correlation_id: ctx.trace_id,
      payload: { issue_id },
    })
  return { enabled }
}
