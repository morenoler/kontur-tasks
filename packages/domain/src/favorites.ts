import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { requireProject, requireIssue } from './permissions.js'
import { emitEvent } from './events.js'
import type {} from './filters.js'

export async function requireSubject(tx: Tx, ctx: Context, kind: string, id: string) {
  if (kind === 'project') return requireProject(tx, ctx, id)
  if (kind === 'issue') return requireIssue(tx, ctx, id)
  if (kind === 'board') {
    const board = await tx
      .selectFrom('boards')
      .select('project_id')
      .where('tenant_id', '=', ctx.tenant_id)
      .where('id', '=', id)
      .executeTakeFirst()
    if (!board) throw new Problem('NOT_FOUND')
    return requireProject(tx, ctx, board.project_id)
  }
  if (kind === 'filter') {
    const filter = await tx
      .selectFrom('filters')
      .select('id')
      .where('tenant_id', '=', ctx.tenant_id)
      .where('owner_id', '=', ctx.user_id)
      .where('id', '=', id)
      .forKeyShare()
      .executeTakeFirst()
    if (!filter) throw new Problem('NOT_FOUND')
    return { archived_at: null }
  }
  throw new Problem('NOT_FOUND')
}
export async function changeFavorite(tx: Tx, ctx: Context, kind: string, id: string, add: boolean) {
  const subject = await requireSubject(tx, ctx, kind, id)
  if (subject.archived_at) throw new Problem('CONFLICT')
  const { tenant_id, user_id } = ctx
  const project_id = kind === 'project' ? id : null
  const issue_id = kind === 'issue' ? id : null
  const board_id = kind === 'board' ? id : null
  const filter_id = kind === 'filter' ? id : null
  const item = add
    ? await tx
        .insertInto('favorites')
        .values({ tenant_id, user_id, project_id, issue_id, board_id, filter_id })
        .onConflict((c) => c.doNothing())
        .returning(['id', 'version'])
        .executeTakeFirst()
    : await tx
        .deleteFrom('favorites')
        .where('user_id', '=', user_id)
        .where(
          project_id ? 'project_id' : issue_id ? 'issue_id' : board_id ? 'board_id' : 'filter_id',
          '=',
          id,
        )
        .returning(['id', 'version'])
        .executeTakeFirst()
  if (item)
    await emitEvent(tx, {
      tenant_id,
      actor_id: user_id,
      aggregate_type: 'favorite',
      aggregate_id: item.id,
      aggregate_version: Number(item.version) + (add ? 0 : 1),
      event_type: add ? 'favorite.added' : 'favorite.removed',
      correlation_id: ctx.trace_id,
      payload: { kind, id },
    })
}

export async function rememberProject(tx: Tx, ctx: Context, project_id: string, issueId?: string) {
  const { tenant_id, user_id } = ctx
  if (issueId) {
    await tx
      .insertInto('recent_items')
      .values({ tenant_id, user_id, project_id: null, issue_id: issueId })
      .onConflict((c) =>
        c.columns(['tenant_id', 'user_id', 'issue_id']).doUpdateSet({
          viewed_at: sql<Date>`clock_timestamp()`,
          updated_at: sql<Date>`clock_timestamp()`,
          version: sql<string>`recent_items.version+1`,
        }),
      )
      .execute()
  }
  await tx
    .insertInto('recent_items')
    .values({ tenant_id, user_id, project_id, issue_id: null })
    .onConflict((c) =>
      c.columns(['tenant_id', 'user_id', 'project_id']).doUpdateSet({
        viewed_at: sql<Date>`clock_timestamp()`,
        updated_at: sql<Date>`clock_timestamp()`,
        version: sql<string>`recent_items.version+1`,
      }),
    )
    .execute()
}
