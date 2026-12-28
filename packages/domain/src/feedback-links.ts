import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SignalInput } from '../../contracts/src/feedback.js'
import type { Context } from './context.js'
import { requireDiscovery, discoveryMember } from './discovery-access.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { feedbackVisible } from './feedback-read.js'
import { feedbackEvent } from './feedback.js'
import { requireSignal } from './feedback-signals.js'
import type { NewIdea } from '../../contracts/src/ideas.js'
import { getIdea, requireIdea } from './idea-read.js'
import { createIdea, bumpIdea } from './ideas.js'

export async function authorizeSignal(tx: Tx, actor: Context, input: SignalInput) {
  const { project_id, excerpts } = input
  await requireDiscovery(tx, actor, project_id, 'edit')
  const ids = [...new Set(excerpts.map((x) => x.item_id.toLowerCase()))]
  const rows = await tx
    .selectFrom('feedback_items as f')
    .innerJoin('feedback_sources as s', 's.id', 'f.source_id')
    .innerJoin('feedback_revisions as r', (j) =>
      j.onRef('r.item_id', '=', 'f.id').onRef('r.revision', '=', 'f.revision'),
    )
    .where('f.project_id', '=', project_id)
    .where('f.id', 'in', ids)
    .where(feedbackVisible(actor))
    .where(discoveryMember(sql`f.project_id`, sql`${actor.user_id}`))
    .select(['f.id', 'f.revision', 'r.body'])
    .execute()
  if (rows.length !== ids.length) throw new Problem('NOT_FOUND')
  return rows
}
export async function createSignal(tx: Tx, actor: Context, input: SignalInput) {
  const { project_id, excerpts, title } = input
  const rows = await authorizeSignal(tx, actor, input)
  const sources = new Map(rows.map((r) => [r.id, { revision: r.revision, points: Array.from(r.body) }]))
  const unique = new Set<string>()
  for (const part of excerpts) {
    const id = part.item_id.toLowerCase()
    const source = sources.get(id)!
    if (source.revision !== part.revision) throw new Problem('STALE_VERSION')
    const key = [id, part.start, part.end].join('/')
    if (unique.has(key)) invalid('excerpts', 'DUPLICATE')
    if (part.end > source.points.length || !source.points.slice(part.start, part.end).join('').trim())
      invalid('excerpts', 'INVALID_RANGE')
    unique.add(key)
  }
  const scope = { tenant_id: actor.tenant_id, project_id }
  const row = await tx
    .insertInto('feedback_signals')
    .values({ ...scope, title, created_by: actor.user_id })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('signal_excerpts')
    .values(
      excerpts.map(({ item_id, revision, start, end }, position) => ({
        ...scope,
        signal_id: row.id,
        item_id,
        revision,
        start_offset: start,
        end_offset: end,
        position,
      })),
    )
    .execute()
  await feedbackEvent(tx, actor, 'feedback_signal', row)
  return { id: row.id, version: Number(row.version) }
}

export async function authorizeSignalLink(tx: Tx, actor: Context, idea: string, signal: string) {
  const { row } = await requireIdea(tx, actor, idea, 'edit')
  await requireSignal(tx, actor, signal, row.project_id)
}
export async function changeSignalLink(
  tx: Tx,
  actor: Context,
  idea_id: string,
  signal_id: string,
  attach: boolean,
  expected?: number,
) {
  const { row } = await requireIdea(tx, actor, idea_id, 'edit', true)
  await requireSignal(tx, actor, signal_id, row.project_id)
  checkVersion(row.version, expected)
  if (attach) {
    const link = await tx
      .insertInto('idea_signals')
      .values({ tenant_id: actor.tenant_id, project_id: row.project_id, idea_id, signal_id })
      .onConflict((c) => c.columns(['tenant_id', 'idea_id', 'signal_id']).doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!link) throw new Problem('CONFLICT')
    const version = await bumpIdea(tx, actor, row.id, 'signal_added')
    return { id: row.id, version }
  }
  const link = await tx
    .deleteFrom('idea_signals')
    .where('idea_id', '=', idea_id)
    .where('signal_id', '=', signal_id)
    .returning('id')
    .executeTakeFirst()
  if (!link) throw new Problem('NOT_FOUND')
  await bumpIdea(tx, actor, row.id, 'signal_removed')
}

export async function authorizeFromSignal(tx: Tx, actor: Context, id: string) {
  const source = await requireSignal(tx, actor, id)
  const { caps } = await requireDiscovery(tx, actor, source.project_id, 'create')
  if (!caps.can_edit) throw new Problem('FORBIDDEN')
  return source.project_id
}
export async function createFromSignal(tx: Tx, actor: Context, id: string, input: NewIdea) {
  const project = await authorizeFromSignal(tx, actor, id)
  const idea = await createIdea(tx, actor, project, input)
  await changeSignalLink(tx, actor, idea.id, id, true, idea.version)
  return getIdea(tx, actor, idea.id)
}
