import { screenFields, historyKey } from './issue-fields.js'
import type {} from '../../db/src/comments-schema.js'
import { sql } from 'kysely'
import type { HistoryEntry, IssueComment } from '../../contracts/src/types.js'
import type { Page } from '../../contracts/src/client.js'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { detachCommentFiles } from './attachment-events.js'
import { forAudience } from './notification-audience.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'
import { notifyMentions } from './notifications.js'
import { commentVisible, issueVisible, requireIssue } from './permissions.js'
import { serviceSharedComment } from './service-sla.js'

type Query = { limit?: number; cursor?: string }
type Input = { body: string; visibility: 'SHARED' | 'INTERNAL'; parent_id?: string | null }
const now = sql<Date>`clock_timestamp()`

function checkBody(body: string, draft = false) {
  if (
    typeof body !== 'string' ||
    body.includes('\0') ||
    Array.from(body).length > 30_000 ||
    (!draft && !body.trim())
  ) {
    invalid('body', 'INVALID_COMMENT')
  }
}

// A deleted root remains a tombstone in its original audience.
function visibleComments(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('comments as c')
    .innerJoin('users as author', 'author.id', 'c.author_id')
    .innerJoin('issues as i', 'i.id', 'c.issue_id')
    .select([
      'c.id',
      'c.issue_id',
      'c.parent_id',
      'c.version',
      'c.author_id',
      'author.name',
      'c.body',
      'c.visibility',
      'c.updated_at',
      sql<number>`(select count(*)::int from public.attachments att where att.tenant_id=c.tenant_id and att.comment_id=c.id and att.deleted_at IS NULL and (att.state='READY' or att.uploader_id=${ctx.user_id}::uuid))`.as(
        'attachment_count',
      ),
      'c.deleted_at',
      sql<string>`to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('created_at'),
    ])
    .where(commentVisible(ctx))
    .where(issueVisible(ctx, 'i', false))
}

type CommentRow = Awaited<ReturnType<ReturnType<typeof visibleComments>['executeTakeFirstOrThrow']>>
function comment(row: CommentRow): IssueComment {
  return {
    id: row.id,
    issue_id: row.issue_id,
    parent_id: row.parent_id,
    version: Number(row.version),
    author: { id: row.author_id, name: row.name },
    body: row.deleted_at ? '' : row.body,
    ...(row.attachment_count && !row.deleted_at && { attachment_count: row.attachment_count }),
    visibility: row.visibility,
    created_at: row.created_at,
    updated_at: row.updated_at.toISOString(),
    deleted_at: row.deleted_at?.toISOString() ?? null,
  }
}

async function authorizedComment(tx: Tx, ctx: Context, id: string, edit: boolean, lock: boolean) {
  const query = visibleComments(tx, ctx).where('c.id', '=', id)
  const row = await (lock ? query.forUpdate('c') : query).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (edit) {
    const access = await requireIssue(tx, ctx, row.issue_id, commentAction(row.visibility))
    if (row.author_id !== ctx.user_id && !access.permissions.includes('comment.moderate'))
      throw new Problem('FORBIDDEN')
  }
  return row
}

/** Tombstones still require the same access before a possible DELETE replay. */
export function requireComment(tx: Tx, ctx: Context, id: string, edit: boolean) {
  return authorizedComment(tx, ctx, id, edit, false)
}

export async function getComments(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  params: Query = {},
): Promise<Page<IssueComment>> {
  await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'comments/' + issueId, params)
  const last = page.position<{ at: string; id: string }>()
  let rows = visibleComments(tx, ctx).where('c.issue_id', '=', issueId)
  if (last) rows = rows.where(sql<boolean>`(c.created_at,c.id)>(${last.at}::timestamptz,${last.id}::uuid)`)
  const result = await rows
    .orderBy('c.created_at')
    .orderBy('c.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(result.map(comment), (row) => ({ at: row.created_at, id: row.id }))
}

async function changed(tx: Tx, ctx: Context, row: CommentRow, action: 'created' | 'updated' | 'deleted') {
  const payload = { issue_id: row.issue_id, visibility: row.visibility, parent_id: row.parent_id }
  const delivery = await forAudience(tx, ctx, row.issue_id, 'comment.' + action, payload)
  const event = await emitEvent(
    tx,
    {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'comment',
      aggregate_id: row.id,
      aggregate_version: row.version,
      event_type: 'comment.' + action,
      correlation_id: ctx.trace_id,
      payload: delivery.payload,
    },
    delivery.consumers,
  )
  if (action !== 'deleted') await notifyMentions(tx, ctx, row.issue_id, event, row.body)
}

export function commentAction(visibility: Input['visibility']) {
  return visibility === 'INTERNAL' ? 'comment.internal' : 'comment.shared'
}

export async function createComment(
  tx: Tx,
  ctx: Context,
  issueId: string,
  input: Input,
): Promise<IssueComment> {
  await requireIssue(tx, ctx, issueId, commentAction(input.visibility))
  checkBody(input.body)
  if (input.parent_id) {
    const parent = await tx
      .selectFrom('comments')
      .select('id')
      .where('id', '=', input.parent_id)
      .where('issue_id', '=', issueId)
      .where('visibility', 'in', input.visibility === 'SHARED' ? ['SHARED'] : ['SHARED', 'INTERNAL'])
      .where('parent_id', 'is', null)
      .where('deleted_at', 'is', null)
      .forShare()
      .executeTakeFirst()
    if (!parent) invalid('parent_id', 'INVALID_PARENT')
  }
  const created = await tx
    .insertInto('comments')
    .values({
      tenant_id: ctx.tenant_id,
      issue_id: issueId,
      author_id: ctx.user_id,
      parent_id: input.parent_id ?? null,
      body: input.body,
      visibility: input.visibility,
      created_at: now,
      updated_at: now,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const row = await requireComment(tx, ctx, created.id, false)
  await changed(tx, ctx, row, 'created')
  if (input.visibility === 'SHARED') await serviceSharedComment(tx, ctx, issueId)
  return comment(row)
}

export async function editComment(
  tx: Tx,
  ctx: Context,
  id: string,
  body: string,
  version?: number,
): Promise<IssueComment> {
  const previous = await authorizedComment(tx, ctx, id, true, true)
  if (previous.deleted_at) throw new Problem('NOT_FOUND')
  checkVersion(previous.version, version)
  checkBody(body)
  if (previous.body === body) return comment(previous)
  await tx
    .updateTable('comments')
    .set({ body, edited_at: now, updated_at: now, version: sql<string>`version+1` })
    .where('id', '=', id)
    .execute()
  const row = await requireComment(tx, ctx, id, false)
  await changed(tx, ctx, row, 'updated')
  return comment(row)
}

export async function deleteComment(tx: Tx, ctx: Context, id: string, version?: number): Promise<void> {
  const previous = await authorizedComment(tx, ctx, id, true, true)
  if (previous.deleted_at) throw new Problem('NOT_FOUND')
  checkVersion(previous.version, version)
  await tx
    .updateTable('comments')
    .set({ body: '', deleted_at: now, updated_at: now, version: sql<string>`version+1` })
    .where('id', '=', id)
    .execute()
  await detachCommentFiles(tx, ctx, id)
  await changed(tx, ctx, await requireComment(tx, ctx, id, false), 'deleted')
}

export async function requireDraftAuthor(tx: Tx, ctx: Context, issueId: string) {
  const access = await requireIssue(tx, ctx, issueId)
  if (!access.permissions.some((p) => p === 'comment.shared' || p === 'comment.internal'))
    throw new Problem('FORBIDDEN')
  return access
}

export async function getDraft(tx: Tx, ctx: Context, issueId: string): Promise<{ body: string }> {
  await requireDraftAuthor(tx, ctx, issueId)
  return (
    (await tx
      .selectFrom('comment_drafts')
      .select('body')
      .where('issue_id', '=', issueId)
      .where('author_id', '=', ctx.user_id)
      .executeTakeFirst()) ?? { body: '' }
  )
}

export async function saveDraft(
  tx: Tx,
  ctx: Context,
  issueId: string,
  body: string,
): Promise<{ body: string }> {
  await requireDraftAuthor(tx, ctx, issueId)
  checkBody(body, true)
  if (!body.trim()) {
    await tx
      .deleteFrom('comment_drafts')
      .where('issue_id', '=', issueId)
      .where('author_id', '=', ctx.user_id)
      .execute()
    return { body: '' }
  }
  await tx
    .insertInto('comment_drafts')
    .values({
      tenant_id: ctx.tenant_id,
      issue_id: issueId,
      author_id: ctx.user_id,
      body,
    })
    .onConflict((c) =>
      c.columns(['tenant_id', 'issue_id', 'author_id']).doUpdateSet({
        body,
        updated_at: now,
        version: sql<string>`comment_drafts.version+1`,
      }),
    )
    .execute()
  return { body }
}

// New restricted fields remain absent until they have an explicit visibility rule.
const publicFields = [
  'key',
  'project_id',
  'summary',
  'description',
  'type_id',
  'priority_id',
  'status_id',
  'resolution_id',
  'resolved_at',
  'creator_id',
  'reporter_id',
  'assignee_id',
  'flagged',
  'start_date',
  'due_date',
  'points',
  'original_seconds',
  'remaining_seconds',
  'spent_seconds',
  'components',
  'labels',
  'parent_id',
  'workflow_version_id',
] as const

export async function getHistory(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  params: Query = {},
): Promise<Page<HistoryEntry>> {
  const grant = await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'history/' + issueId, params)
  const last = page.position<{ at: string; id: string }>()
  let rows = tx
    .selectFrom('issue_changes as h')
    .innerJoin('users as u', 'u.id', 'h.actor_id')
    .innerJoin('issues as i', 'i.id', 'h.issue_id')
    .leftJoin('issues as linked', (j) =>
      j
        .on(
          sql<boolean>`linked.id = case when h.kind in ('issue.linked','issue.unlinked')
         then coalesce(h.after_data->>'linked_issue_id', h.before_data->>'linked_issue_id')::uuid end`,
        )
        .on(issueVisible(ctx, 'linked')),
    )
    .select([
      'linked.key as linked_key',
      'h.id',
      'h.issue_id',
      'h.issue_version',
      'h.actor_id',
      'u.name',
      'h.kind',
      'h.before_data',
      'h.after_data',
      sql<string>`to_char(h.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
        'occurred_at',
      ),
    ])
    .where('h.issue_id', '=', issueId)
    .where(issueVisible(ctx, 'i', false))
    .where((eb) =>
      eb.or([
        eb('h.kind', 'in', [
          'issue.created',
          'issue.updated',
          'issue.worklogged',
          'issue.converted',
          'issue.transitioned',
          'issue.workflow_changed',
        ]),
        eb('linked.id', 'is not', null),
      ]),
    )
  if (last) rows = rows.where(sql<boolean>`(h.occurred_at,h.id)<(${last.at}::timestamptz,${last.id}::uuid)`)
  const data = await rows
    .orderBy('h.occurred_at', 'desc')
    .orderBy('h.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const parents = new Set<string>()
  for (const entry of data) {
    for (const id of [entry.before_data.parent_id, entry.after_data.parent_id]) {
      if (typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) parents.add(id)
    }
  }
  const visible = new Set(
    parents.size
      ? (
          await tx
            .selectFrom('issues as i')
            .select('i.id')
            .where('i.id', 'in', [...parents])
            .where(issueVisible(ctx, 'i', false))
            .execute()
        ).map((row) => row.id)
      : [],
  )
  const custom = data.some((entry) => Object.keys(entry.after_data).some((k) => k.startsWith('cf[')))
    ? (
        await screenFields(
          tx,
          ctx,
          { project_id: grant.project_id, type_id: grant.type_id, issue_id: issueId },
          'VIEW',
        )
      ).map((f) => historyKey(f.id))
    : []
  const entries: HistoryEntry[] = data.map((row) => {
    const changes: HistoryEntry['changes'] = {}
    if (row.linked_key) {
      const added = row.kind === 'issue.linked'
      const { kind, direction } = added ? row.after_data : row.before_data
      const link = { key: row.linked_key, kind, direction }
      changes.link = added ? { from: null, to: link } : { from: link, to: null }
    }
    for (const field of [...publicFields, ...custom]) {
      if (!Object.hasOwn(row.before_data, field) && !Object.hasOwn(row.after_data, field)) continue
      const from = row.before_data[field] ?? null
      const to = row.after_data[field] ?? null
      if (
        field === 'parent_id' &&
        [from, to].some((id) => id !== null && (typeof id !== 'string' || !visible.has(id)))
      )
        continue
      if (field === 'project_id' && [from, to].some((id) => id !== null && id !== grant.project_id)) continue
      changes[field] = { from, to }
    }
    return {
      id: row.id,
      issue_id: row.issue_id,
      version: Number(row.issue_version),
      action: row.kind,
      changes,
      occurred_at: row.occurred_at,
      actor: { id: row.actor_id, name: row.name },
    }
  })
  return page.finish(entries, (row) => ({ at: row.occurred_at, id: row.id }))
}
