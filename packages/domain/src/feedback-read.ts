import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/feedback-schema.js'
import type {
  FeedbackSource,
  FeedbackQuery,
  FeedbackSummary,
  FeedbackItem,
} from '../../contracts/src/feedback.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { discoveryMember, requireDiscovery } from './discovery-access.js'
import { paging } from './members.js'

type SourceRow = {
  source_id: string
  source_name: string
  source_version: string
  project_id: string
  owner_id: string
  owner_name: string | null
}
const sourceColumns = [
  's.id as source_id',
  's.name as source_name',
  's.version as source_version',
  's.project_id',
  's.owner_id',
  'u.name as owner_name',
] as const
function sourceCard(row: SourceRow): FeedbackSource {
  return {
    id: row.source_id,
    version: Number(row.source_version),
    project_id: row.project_id,
    name: row.source_name,
    owner: row.owner_name === null ? null : { id: row.owner_id, name: row.owner_name },
  }
}

function sources(tx: Tx) {
  return tx
    .selectFrom('feedback_sources as s')
    .leftJoin('users as u', (j) =>
      j.onRef('u.id', '=', 's.owner_id').on(discoveryMember(sql`s.project_id`, sql`u.id`)),
    )
    .select(sourceColumns)
}
export async function feedbackSources(
  tx: Tx,
  actor: Context,
  secret: string,
  project: string,
  input: PageQuery,
) {
  const { caps } = await requireDiscovery(tx, actor, project)
  const page = paging(actor, secret, 'feedback.sources', { ...input, project })
  const after = page.position<string>()
  let query = sources(tx).where('s.project_id', '=', project)
  if (!caps.can_edit) query = query.where('s.owner_id', '=', actor.user_id)
  if (after) query = query.where('s.id', '>', after)
  const rows = await query
    .orderBy('s.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(sourceCard), (row) => row.id)
}

export async function getSource(tx: Tx, actor: Context, id: string, project?: string, lock = false) {
  const row = await sources(tx).where('s.id', '=', id).executeTakeFirst()
  if (!row || (project && project.toLowerCase() !== row.project_id)) throw new Problem('NOT_FOUND')
  const { caps } = await requireDiscovery(tx, actor, row.project_id, 'read', lock)
  if (row.owner_id !== actor.user_id && !caps.can_edit) throw new Problem('NOT_FOUND')
  return sourceCard(row)
}

// The project is a necessary outer scope. An idea or a signal is never a reader grant.
// Aliases s (source) and f (item) must refer to the same project.
export function feedbackVisible(actor: Context) {
  return sql<boolean>`(
    s.owner_id=${actor.user_id}::uuid or
    (f.approved_at is not null and exists(
      select 1 from public.feedback_readers fr where fr.tenant_id=f.tenant_id
        and fr.item_id=f.id and fr.user_id=${actor.user_id}::uuid
    ))
  )`
}
const meta = ['r.customer_id', 'r.author', 'r.organization_id', 'r.organization', 'r.occurred_at'] as const
function current(tx: Tx, actor: Context) {
  return tx
    .selectFrom('feedback_items as f')
    .innerJoin('feedback_sources as s', 's.id', 'f.source_id')
    .innerJoin('feedback_revisions as r', (j) =>
      j.onRef('r.item_id', '=', 'f.id').onRef('r.revision', '=', 'f.revision'),
    )
    .leftJoin('users as u', (j) =>
      j.onRef('u.id', '=', 's.owner_id').on(discoveryMember(sql`s.project_id`, sql`u.id`)),
    )
    .where(feedbackVisible(actor))
    .where(discoveryMember(sql`f.project_id`, sql`${actor.user_id}`))
    .select([
      ...sourceColumns,
      ...meta,
      'f.id',
      'f.revision',
      'f.version',
      'f.external_key',
      'f.created_at',
      'f.approved_at',
    ])
}
type Row = Awaited<ReturnType<ReturnType<typeof current>['executeTakeFirstOrThrow']>>
function summary(actor: Context, row: Row): FeedbackSummary {
  return {
    id: row.id,
    project_id: row.project_id,
    version: Number(row.version),
    source: sourceCard(row),
    external_key: row.external_key,
    revision: row.revision,
    created_at: row.created_at.toISOString(),
    approved_at: row.approved_at?.toISOString() ?? null,
    can_manage: row.owner_id === actor.user_id,
    author: row.author,
    customer_id: row.customer_id,
    organization: row.organization,
    organization_id: row.organization_id,
    occurred_at: row.occurred_at.toISOString(),
  }
}
export async function inbox(tx: Tx, actor: Context, secret: string, project: string, input: FeedbackQuery) {
  await requireDiscovery(tx, actor, project)
  const page = paging(actor, secret, 'feedback.inbox', { ...input, project })
  const cursor = page.position<{ at: string; id: string }>()
  let query = current(tx, actor)
    .where('f.project_id', '=', project)
    .select(sql<string>`f.created_at::text`.as('stamp'))
  if (input.q)
    query = query.where(
      sql<boolean>`strpos(lower(concat_ws(' ',r.author,r.organization,r.body,f.external_key,s.name) collate pg_catalog."pg_c_utf8"),${input.q.toLowerCase()})>0`,
    )
  if (input.status) query = query.where('f.approved_at', input.status === 'SHARED' ? 'is not' : 'is', null)
  if (cursor)
    query = query.where(
      sql<boolean>`(f.created_at<${cursor.at}::timestamptz or (f.created_at=${cursor.at}::timestamptz and f.id>${cursor.id}::uuid))`,
    )
  const rows = await query
    .orderBy('f.created_at', 'desc')
    .orderBy('f.id')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(rows, (r) => ({ id: r.id, at: r.stamp }))
  return { ...result, data: result.data.map((row) => summary(actor, row)) }
}

export async function requireFeedback(tx: Tx, actor: Context, id: string, manage = false, lock = false) {
  const ref = await tx
    .selectFrom('feedback_items')
    .select('project_id')
    .where('id', '=', id)
    .executeTakeFirst()
  if (!ref) throw new Problem('NOT_FOUND')
  await requireDiscovery(tx, actor, ref.project_id, 'read', lock)
  let query = current(tx, actor).where('f.id', '=', id).select('r.body')
  if (lock) query = query.forUpdate('f')
  const row = await query.executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (manage && row.owner_id !== actor.user_id) throw new Problem('FORBIDDEN')
  return row
}
export async function getFeedback(tx: Tx, actor: Context, id: string): Promise<FeedbackItem> {
  const row = await requireFeedback(tx, actor, id)
  const card = summary(actor, row)
  const readers = card.can_manage
    ? await tx
        .selectFrom('feedback_readers as g')
        .innerJoin('users as u', 'u.id', 'g.user_id')
        .where('g.item_id', '=', row.id)
        .where(discoveryMember(sql`${row.project_id}`, sql`u.id`))
        .select(['u.id', 'u.name'])
        .orderBy('u.name')
        .orderBy('u.id')
        .execute()
    : []
  return { ...card, body: row.body, readers }
}
