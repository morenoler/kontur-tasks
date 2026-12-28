import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SignalSummary, SignalDetail, IdeaSignalPage } from '../../contracts/src/feedback.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { requireDiscovery, discoveryMember } from './discovery-access.js'
import { requireIdea } from './idea-read.js'
import { feedbackVisible } from './feedback-read.js'
import { paging } from './members.js'

// Filter before counting, pagination or selecting a title. Never apply an old
// excerpt's offsets to a new revision, even for the owner of the source.
function visible(tx: Tx, actor: Context, project: string, idea?: string) {
  let query = tx
    .selectFrom('feedback_signals as g')
    .innerJoin('signal_excerpts as x', 'x.signal_id', 'g.id')
    .innerJoin('feedback_items as f', (j) =>
      j.onRef('f.id', '=', 'x.item_id').onRef('f.revision', '=', 'x.revision'),
    )
    .innerJoin('feedback_revisions as r', (j) =>
      j.onRef('r.item_id', '=', 'f.id').onRef('r.revision', '=', 'f.revision'),
    )
    .innerJoin('feedback_sources as s', 's.id', 'f.source_id')
    .where('g.project_id', '=', project)
    .where(feedbackVisible(actor))
    .where(discoveryMember(sql`g.project_id`, sql`${actor.user_id}`))
  if (idea)
    query = query.where(sql<boolean>`exists(select 1 from public.idea_signals l
    where l.tenant_id=g.tenant_id and l.signal_id=g.id and l.idea_id=${idea}::uuid)`)
  return query
}
const totals = [
  sql<number>`count(distinct r.customer_id)::integer`.as('customers'),
  sql<number>`count(distinct r.organization_id)::integer`.as('organizations'),
] as const
function summaries(tx: Tx, actor: Context, project: string, idea?: string) {
  return visible(tx, actor, project, idea)
    .groupBy('g.id')
    .select([
      'g.id',
      'g.project_id',
      'g.created_at',
      'g.version',
      ...totals,
      sql<string>`g.created_at::text`.as('stamp'),
      sql<string | null>`case when count(*)=(select count(*) from public.signal_excerpts y
      where y.tenant_id=g.tenant_id and y.signal_id=g.id) then g.title else null end`.as('title'),
    ])
}
type Summary = Awaited<ReturnType<ReturnType<typeof summaries>['executeTakeFirstOrThrow']>>
function signalCard(row: Summary): SignalSummary {
  return {
    id: row.id,
    project_id: row.project_id,
    version: Number(row.version),
    title: row.title,
    customers: row.customers,
    organizations: row.organizations,
    created_at: row.created_at.toISOString(),
  }
}

async function signalPage(
  tx: Tx,
  actor: Context,
  secret: string,
  project: string,
  input: PageQuery,
  idea?: string,
) {
  const page = paging(actor, secret, idea ? 'idea.signals' : 'feedback.signals', {
    ...input,
    project,
    idea: idea ?? null,
  })
  const cursor = page.position<{ id: string; at: string }>()
  let query = summaries(tx, actor, project, idea)
  if (cursor)
    query = query.where(sql<boolean>`(g.created_at<${cursor.at}::timestamptz or
    (g.created_at=${cursor.at}::timestamptz and g.id>${cursor.id}::uuid))`)
  const rows = await query
    .orderBy('g.created_at', 'desc')
    .orderBy('g.id')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(rows, (r) => ({ id: r.id, at: r.stamp }))
  return { ...result, data: result.data.map(signalCard) }
}
export async function projectSignals(
  tx: Tx,
  actor: Context,
  secret: string,
  project: string,
  input: PageQuery,
) {
  await requireDiscovery(tx, actor, project)
  return signalPage(tx, actor, secret, project, input)
}
export async function ideaSignals(
  tx: Tx,
  actor: Context,
  secret: string,
  idea: string,
  input: PageQuery,
): Promise<IdeaSignalPage> {
  const { row } = await requireIdea(tx, actor, idea)
  const page = await signalPage(tx, actor, secret, row.project_id, input, idea)
  // A single customer can appear in several signals and on different pages.
  const counts = await visible(tx, actor, row.project_id, idea).select(totals).executeTakeFirstOrThrow()
  return { ...page, totals: counts }
}
export async function requireSignal(tx: Tx, actor: Context, id: string, project?: string) {
  const ref = await tx
    .selectFrom('feedback_signals')
    .where('id', '=', id)
    .select('project_id')
    .executeTakeFirst()
  if (!ref || (project && ref.project_id !== project)) throw new Problem('NOT_FOUND')
  await requireDiscovery(tx, actor, ref.project_id)
  const signal = await summaries(tx, actor, ref.project_id).where('g.id', '=', id).executeTakeFirst()
  if (!signal) throw new Problem('NOT_FOUND')
  return signalCard(signal)
}
export async function getSignal(tx: Tx, actor: Context, id: string): Promise<SignalDetail> {
  const signal = await requireSignal(tx, actor, id)
  const rows = await visible(tx, actor, signal.project_id)
    .where('g.id', '=', id)
    .select([
      'x.item_id',
      'x.revision',
      'x.start_offset as start',
      'x.end_offset as end',
      's.name as source_name',
      'r.customer_id',
      'r.organization_id',
      'r.author',
      'r.organization',
      'r.occurred_at',
      sql<string>`substring(r.body from x.start_offset+1 for x.end_offset-x.start_offset)`.as('quote'),
    ])
    .orderBy('x.position')
    .execute()
  if (!rows.length) throw new Problem('NOT_FOUND')
  const ideas = await tx
    .selectFrom('idea_signals as l')
    .innerJoin('ideas as i', 'i.id', 'l.idea_id')
    .where('l.signal_id', '=', id)
    .select(['i.id', 'i.title'])
    .orderBy('i.title')
    .orderBy('i.id')
    .execute()
  return { ...signal, excerpts: rows.map((r) => ({ ...r, occurred_at: r.occurred_at.toISOString() })), ideas }
}
