import { finishedValues } from './ai-lifecycle.js'
import { randomUUID } from 'node:crypto'
import { sql, type Selectable } from 'kysely'
import type { Tx, DB } from '../../db/src/index.js'
import type { PageQuery } from '../../contracts/src/access.js'
import type { AiFailure, AiReceipt, AiRequest, AiSession, AiSummary } from '../../contracts/src/ai-model.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { internalMember } from './teams.js'
import { holdAccess, lockAccess } from './access.js'
import { checkVersion, Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'
import type { AiRuntime } from './ai-settings.js'
import { aiContext } from './ai-context.js'
import { reserveRequest } from './ai-usage.js'
import { clearProposals, readReview } from './ai-review.js'
import { validateSimilar } from './ai-actions.js'

export type AiRow = Selectable<DB['ai_sessions']>
export function receipt(row: Pick<AiRow, 'state' | 'version' | 'id'>): AiReceipt {
  return { id: row.id, state: row.state, version: Number(row.version) }
}
function summary(
  row: Pick<AiRow, 'state' | 'version' | 'id' | 'created_at' | 'updated_at' | 'mode'>,
): AiSummary {
  return {
    ...receipt(row),
    mode: row.mode,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }
}

export async function startSession(tx: Tx, ctx: Context, runtime: AiRuntime, input: AiRequest) {
  internalMember(ctx)
  await lockAccess(tx, ctx)
  const id = randomUUID(),
    created_at = new Date()
  const work = await aiContext(tx, ctx, runtime, input, created_at)
  const purge_after = new Date(created_at.getTime() + work.policy.retention_hours * 3600000)
  await reserveRequest(tx, ctx, work.active, id, 'WORKSPACE')
  const row = await tx
    .insertInto('ai_sessions')
    .values({
      id,
      created_at,
      updated_at: created_at,
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      project_id: work.project.id,
      settings_id: work.active.settings_id,
      policy_version: work.active.version,
      mode: input.mode,
      state: 'CREATED',
      request: input,
      source_hash: work.sourceHash,
      purge_after,
    })
    .returning(['id', 'version', 'state'])
    .executeTakeFirstOrThrow()
  if (work.sources.length)
    await tx
      .insertInto('ai_targets')
      .values(
        work.sources.map(({ issue }) => ({
          tenant_id: ctx.tenant_id,
          session_id: id,
          issue_id: issue.id,
          issue_version: issue.version,
        })),
      )
      .execute()
  await audit(tx, ctx, {
    action: 'ai.started',
    target_type: 'ai_session',
    target_id: id,
    changes: { mode: input.mode, count: work.sources.length },
  })
  return receipt(row)
}

export async function listSessions(tx: Tx, ctx: Context, secret: string, params: PageQuery) {
  internalMember(ctx)
  const page = paging(ctx, secret, 'ai/sessions', params)
  const cursor = page.position<{ at: string; id: string }>()
  let rows = tx
    .selectFrom('ai_sessions')
    .select(['id', 'version', 'state', 'mode', 'created_at', 'updated_at'])
    .where('actor_id', '=', ctx.user_id)
    .where('purge_after', '>', new Date())
  if (cursor) rows = rows.where(sql<boolean>`(created_at,id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)`)
  const data = await rows
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(data.map(summary), (item) => ({ at: item.created_at, id: item.id }))
}

export async function ownSession(tx: Tx, ctx: Context, id: string, lock = false) {
  internalMember(ctx)
  const row = await tx
    .selectFrom('ai_sessions')
    .selectAll()
    .where('id', '=', id)
    .where('actor_id', '=', ctx.user_id)
    .where('purge_after', '>', new Date())
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

export async function refreshSources(tx: Tx, ctx: Context, runtime: AiRuntime, row: AiRow) {
  if (!row.request) throw new Problem('CONFLICT')
  if (row.purge_after.getTime() <= Date.now() || (row.expires_at && row.expires_at.getTime() <= Date.now()))
    throw new Problem('LINK_EXPIRED')
  const current = await aiContext(tx, ctx, runtime, row.request, row.created_at)
  if (current.active.version !== Number(row.policy_version) || current.active.settings_id !== row.settings_id)
    throw new Problem('FEATURE_DISABLED')
  if (current.sourceHash !== row.source_hash) throw new Problem('STALE_VERSION')
  return current
}
export function reasonFor(error: unknown): AiFailure {
  if (error instanceof Problem) {
    if (error.code === 'LINK_EXPIRED') return 'EXPIRED'
    if (error.code === 'STALE_VERSION') return 'STALE_SOURCE'
    if (error.code === 'FEATURE_DISABLED') return 'UNAVAILABLE'
    if (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN') return 'ACCESS_CHANGED'
  }
  return 'INVALID_RESPONSE'
}

async function visibleResults(tx: Tx, ctx: Context, id: string) {
  const rows = await tx
    .selectFrom('ai_approvals')
    .select('result')
    .where('actor_id', '=', ctx.user_id)
    .where('session_id', '=', id)
    .orderBy('created_at')
    .orderBy('proposal_id')
    .execute()
  const ids = rows.flatMap((r) => (r.result.issue_id ? [r.result.issue_id] : []))
  const visible = ids.length
    ? await tx
        .selectFrom('issues as i')
        .where('i.id', 'in', ids)
        .where(issueVisible(ctx))
        .select(['i.id', 'i.key'])
        .execute()
    : []
  return rows.flatMap(({ result }) => {
    if (!result.issue_id) return [result]
    const item = visible.find((i) => i.id === result.issue_id)
    return item ? [{ ...result, key: item.key }] : []
  })
}
export async function getSession(tx: Tx, ctx: Context, runtime: AiRuntime, id: string): Promise<AiSession> {
  await holdAccess(tx, ctx)
  const row = await ownSession(tx, ctx, id)
  const data: AiSession = { ...summary(row), review: null, failure: row.failure, results: [] }
  if (row.state === 'APPLIED') data.results = await visibleResults(tx, ctx, id)
  if (row.state === 'AWAITING_REVIEW') {
    try {
      await refreshSources(tx, ctx, runtime, row)
      const review = await readReview(tx, row)
      await validateSimilar(tx, ctx, review.diff)
      data.review = review
    } catch (error) {
      if (!(error instanceof Problem)) throw error
      const failure = reasonFor(error)
      // Discard the entire invalid preview, including dependent titles. A
      // concurrent cancel, apply or sweep wins over this observed version.
      if (failure === 'ACCESS_CHANGED' || failure === 'STALE_SOURCE' || failure === 'EXPIRED') {
        const closed = await tx
          .updateTable('ai_sessions')
          .where('id', '=', id)
          .where('version', '=', row.version)
          .where('state', '=', 'AWAITING_REVIEW')
          .set({ ...finishedValues(), state: 'FAILED', failure })
          .returning(['id', 'version', 'state', 'mode', 'created_at', 'updated_at'])
          .executeTakeFirst()
        if (closed) {
          await clearProposals(tx, id)
          return { ...data, ...summary(closed), failure }
        }
      }
      return { ...data, state: 'FAILED', failure }
    }
  }
  return data
}

export async function cancelSession(tx: Tx, ctx: Context, id: string, version?: number) {
  await holdAccess(tx, ctx)
  const row = await ownSession(tx, ctx, id, true)
  if (row.state === 'CANCELLED') return receipt(row)
  if (row.state === 'APPLIED' || row.state === 'FAILED') throw new Problem('CONFLICT')
  checkVersion(row.version, version)
  const saved = await tx
    .updateTable('ai_sessions')
    .where('id', '=', id)
    .set({ ...finishedValues(), state: 'CANCELLED' })
    .returning(['id', 'version', 'state'])
    .executeTakeFirstOrThrow()
  await clearProposals(tx, id)
  await audit(tx, ctx, { action: 'ai.cancelled', target_type: 'ai_session', target_id: id })
  return receipt(saved)
}
