import { changeNoticeVisible } from './ops-change-notice.js'
import { ruleMessageVisible } from './rule-message.js'
import { incidentNoticeVisible } from './ops-notice.js'
import type { Tx } from '../../db/src/index.js'
import { sql } from 'kysely'
import type { Context } from './context.js'
import { decodeCursor, encodeCursor } from './pagination.js'
import { digestVisible } from './subscriptions.js'
import { filterVisible } from './filter-access.js'
import { boardFilterVisible } from './board-source.js'
import { commentVisible, issueVisible, projectVisible } from './permissions.js'
import { Problem } from './errors.js'

export interface StreamPosition {
  offset: string
  revision: string
}
interface Signal {
  type: string
  id?: string
  version?: number
}
interface Batch {
  position: StreamPosition
  messages: { position: StreamPosition; signal: Signal }[]
  more: boolean
}
const pageSize = 100
function scope(ctx: Context) {
  return { tenant_id: ctx.tenant_id, user_id: ctx.user_id, access_revision: 'journal-v1', query: 'sse' }
}
export function eventCursor(secret: string, ctx: Context, cursor: StreamPosition) {
  return encodeCursor(secret, scope(ctx), cursor)
}
function single(position: StreamPosition, type?: string): Batch {
  return {
    position,
    more: false,
    messages: type
      ? [
          {
            position,
            signal: type === 'access_changed' ? { type, version: Number(position.revision) } : { type },
          },
        ]
      : [],
  }
}
async function tail(tx: Tx, ctx: Context): Promise<StreamPosition> {
  const latest = await tx
    .selectFrom('event_journal')
    .select('position')
    .where('tenant_id', '=', ctx.tenant_id)
    .orderBy('position', 'desc')
    .limit(1)
    .executeTakeFirst()
  return { offset: latest?.position ?? '0', revision: ctx.access_revision }
}
export async function beginSignals(tx: Tx, ctx: Context, secret: string, token?: string): Promise<Batch> {
  const latest = await tail(tx, ctx)
  if (!token) return single(latest)
  try {
    if (token.length > 1024) return single(latest, 'resync_required')
    const last = decodeCursor<StreamPosition>(secret, scope(ctx), token)
    if (last.revision !== ctx.access_revision) return single(latest, 'access_changed')
    if (BigInt(last.offset) > BigInt(latest.offset)) return single(latest, 'resync_required')
    return single(last)
  } catch (error) {
    if (error instanceof Problem && error.code === 'CURSOR_INVALID') return single(latest, 'resync_required')
    throw error
  }
}

/** Fixed work per page, including empty or private pages. Never send an event payload or a raw offset. */
export async function readSignals(
  tx: Tx,
  ctx: Context,
  last: StreamPosition,
  sessionId?: string,
): Promise<Batch> {
  if (sessionId) {
    // Do not renew an idle session simply because a browser tab has an open stream.
    const alive = await tx
      .selectFrom('sessions')
      .select('id')
      .where('id', '=', sessionId)
      .where('user_id', '=', ctx.user_id)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', sql<Date>`clock_timestamp()`)
      .where('last_seen_at', '>', sql<Date>`clock_timestamp()-interval '12 hours'`)
      .executeTakeFirst()
    if (!alive) throw new Problem('UNAUTHENTICATED')
  }
  if (ctx.access_revision !== last.revision) return single(await tail(tx, ctx), 'access_changed')
  const batch = tx
    .selectFrom('event_journal')
    .select(['position', 'event_id', 'aggregate_type', 'aggregate_id', 'aggregate_version', 'event_type'])
    .where('tenant_id', '=', ctx.tenant_id)
    .where('position', '>', last.offset)
    .orderBy('position')
    .limit(pageSize)
    .as('j')
  const rows = await tx
    .selectFrom(batch)
    .leftJoin('comments as c', (j) =>
      j.onRef('c.id', '=', 'j.aggregate_id').on('j.aggregate_type', '=', 'comment').on(commentVisible(ctx)),
    )
    .leftJoin('notifications as n', (j) =>
      j
        .onRef('n.id', '=', 'j.aggregate_id')
        .on('j.aggregate_type', '=', 'notification')
        .on('n.user_id', '=', ctx.user_id)
        .on(ruleMessageVisible(ctx))
        .on(incidentNoticeVisible())
        .on(changeNoticeVisible())
        .on(
          sql<boolean>`(n.comment_id is null or exists(select 1 from public.comments nc
            where nc.id=n.comment_id and nc.issue_id=n.issue_id and nc.tenant_id=n.tenant_id
            and ${commentVisible(ctx, 'nc')} and nc.deleted_at is null))`,
        ),
    )
    .leftJoin('outbox_events as interaction', (j) =>
      j
        .onRef('interaction.id', '=', 'j.event_id')
        .on(
          sql<boolean>`(j.aggregate_type='issue_vote' OR (j.aggregate_type='issue_watch' AND interaction.actor_id=${ctx.user_id}::uuid))`,
        ),
    )
    .leftJoin('attachments as file', (j) =>
      j.onRef('file.id', '=', 'j.aggregate_id').on('j.aggregate_type', '=', 'attachment')
        .on(sql<boolean>`(file.uploader_id=${ctx.user_id}::uuid OR (file.state='READY' AND j.event_type IN ('attachment.ready','attachment.removed')))
        AND (file.comment_id IS NULL OR EXISTS (SELECT 1 FROM public.comments fc WHERE fc.id=file.comment_id
          AND fc.tenant_id=file.tenant_id AND fc.deleted_at IS NULL AND ${commentVisible(ctx, 'fc')}))`),
    )
    .leftJoin('approvals as a', (j) =>
      j.onRef('a.id', '=', 'j.aggregate_id').on('j.aggregate_type', '=', 'approval'),
    )
    .leftJoin('sprints as sp', (j) =>
      j.onRef('sp.id', '=', 'j.aggregate_id').on('j.aggregate_type', '=', 'sprint'),
    )
    .leftJoin('boards as b', (j) =>
      j
        .on(sql<boolean>`b.id=case when j.aggregate_type='board' then j.aggregate_id else sp.board_id end`)
        .on(boardFilterVisible(ctx))
        .on(
          sql<boolean>`exists(select from public.projects bp where bp.id=b.home_project_id and ${projectVisible(ctx, 'bp', true)})`,
        ),
    )
    .leftJoin('releases as rel', (j) =>
      j
        .onRef('rel.id', '=', 'j.aggregate_id')
        .on('j.aggregate_type', '=', 'release')
        .on('j.event_type', '!=', 'release.membership')
        .on(
          sql<boolean>`exists(select from public.projects rp where rp.id=rel.project_id and ${projectVisible(ctx, 'rp', true)})`,
        ),
    )
    .leftJoin('projects as p', (j) =>
      j.onRef('p.id', '=', 'j.aggregate_id').on('j.aggregate_type', '=', 'project').on(projectVisible(ctx)),
    )
    .leftJoin('issues as i', (j) =>
      j
        .on(
          sql<boolean>`i.id = case when j.aggregate_type='issue' then j.aggregate_id else coalesce(c.issue_id,n.issue_id,a.issue_id,file.issue_id,(interaction.payload->>'issue_id')::uuid) end`,
        )
        .on(issueVisible(ctx)),
    )
    .select([
      'j.position',
      'j.event_type',
      'j.aggregate_type',
      'j.aggregate_id',
      'j.aggregate_version',
      sql<boolean>`j.aggregate_type='digest' and exists (
        select from public.filter_digests d
         join public.filter_subscriptions fs on fs.tenant_id=d.tenant_id and fs.id=d.subscription_id
         join public.filters saved on saved.tenant_id=d.tenant_id and saved.id=fs.filter_id
         where d.id=j.aggregate_id and ${digestVisible(ctx)})`.as('digest'),
      sql<boolean>`j.aggregate_type='filter' and exists(
        select from public.filters saved where saved.id=j.aggregate_id and ${filterVisible(ctx, 'saved')})`.as(
        'saved',
      ),
      'p.id as project',
      'rel.id as release',
      'b.id as board',
      'i.id as issue',
      'i.version as issue_version',
      'n.id as notification',
      'c.id as comment',
    ])
    .orderBy('j.position')
    .execute()
  if (rows.length && BigInt(rows[0]!.position) !== BigInt(last.offset) + 1n)
    return single(await tail(tx, ctx), 'resync_required')
  const result: Batch = { position: last, messages: [], more: rows.length === pageSize }
  for (const row of rows) {
    const position = { offset: row.position, revision: ctx.access_revision }
    result.position = position
    let type: string | undefined
    if (row.digest) type = 'digest.created'
    else if (row.saved) type = 'filter.updated'
    else if (row.release) type = 'release.updated'
    else if (row.board) type = 'board.updated'
    else if (row.project) type = 'project.updated'
    else if (row.issue) {
      if (row.notification)
        type = row.event_type === 'notification.created' ? 'notification.created' : 'notification.updated'
      else if (row.comment) type = 'comment.changed'
      else if (['approval', 'issue_watch', 'issue_vote', 'attachment'].includes(row.aggregate_type))
        type = 'issue.updated'
      else if (row.aggregate_type === 'issue')
        type = row.event_type === 'issue.created' ? 'issue.created' : 'issue.updated'
    }
    if (type)
      result.messages.push({
        position,
        signal: ['approval', 'issue_watch', 'issue_vote', 'attachment'].includes(row.aggregate_type)
          ? { type, id: row.issue!, version: Number(row.issue_version) }
          : { type, id: row.aggregate_id, version: Number(row.aggregate_version) },
      })
  }
  return result
}
