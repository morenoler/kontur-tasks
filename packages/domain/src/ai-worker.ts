import { sql } from 'kysely'
import { ZodError } from 'zod'
import type { Tx } from '../../db/src/index.js'
import type { AiFailure } from '../../contracts/src/ai-model.js'
import { activeContext } from './context.js'
import { Problem } from './errors.js'
import { buildTurn } from './ai-format.js'
import { finishedValues } from './ai-lifecycle.js'
import type { AiTurn, Inference } from './ai-provider.js'
import type { AiRuntime } from './ai-settings.js'
import { draftReview } from './ai-review.js'
import { type AiRow, refreshSources, reasonFor } from './ai-state.js'

export type AiJob = { id: string; version: string; turn: AiTurn }

async function actorFor(tx: Tx, row: AiRow) {
  return activeContext(tx, { tenant_id: row.tenant_id, user_id: row.actor_id, trace_id: row.id })
}
async function fail(tx: Tx, id: string, reason: AiFailure) {
  await tx
    .updateTable('ai_sessions')
    .where('id', '=', id)
    .set({ ...finishedValues(), state: 'FAILED', failure: reason })
    .execute()
}
export async function holdTenant(tx: Tx, tenant: string) {
  await tx.selectFrom('tenants').select('id').where('id', '=', tenant).forShare().executeTakeFirstOrThrow()
}

export async function claimInference(
  tx: Tx,
  tenant: string,
  runtime: AiRuntime,
): Promise<AiJob | false | undefined> {
  await holdTenant(tx, tenant)
  const row = await tx
    .selectFrom('ai_sessions')
    .selectAll()
    .where('state', '=', 'CREATED')
    .where('tenant_id', '=', tenant)
    .orderBy('created_at')
    .orderBy('id')
    .forUpdate()
    .skipLocked()
    .limit(1)
    .executeTakeFirst()
  if (!row) return
  try {
    const ctx = await actorFor(tx, row)
    const c = await refreshSources(tx, ctx, runtime, row)
    const turn = buildTurn(c, runtime.deployment!)
    const job = await tx
      .updateTable('ai_sessions')
      .where('id', '=', row.id)
      .set({
        state: 'RUNNING',
        version: sql<string>`version+1`,
        lease_until: new Date(Date.now() + 90000),
        updated_at: new Date(),
      })
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    return { ...job, turn }
  } catch (error) {
    if (!(error instanceof Problem)) throw error
    await fail(tx, row.id, reasonFor(error))
    return false
  }
}

export async function finishInference(
  tx: Tx,
  tenant: string,
  runtime: AiRuntime,
  job: AiJob,
  answer: Inference,
) {
  await holdTenant(tx, tenant)
  const row = await tx
    .selectFrom('ai_sessions')
    .selectAll()
    .where('id', '=', job.id)
    .where('state', '=', 'RUNNING')
    .where('version', '=', job.version)
    .forUpdate()
    .executeTakeFirst()
  if (!row) return
  if (!row.lease_until || row.lease_until.getTime() <= Date.now() || answer.status === 'CANCELLED')
    return fail(tx, row.id, 'INTERRUPTED')
  if (answer.status !== 'OK') return fail(tx, row.id, answer.status)
  try {
    const ctx = await actorFor(tx, row)
    const c = await refreshSources(tx, ctx, runtime, row)
    const { diff, ...review } = await draftReview(tx, ctx, c, row, answer.content)
    await tx
      .insertInto('ai_proposals')
      .values(
        diff.map((action, position) => ({
          id: action.id,
          tenant_id: tenant,
          session_id: job.id,
          action,
          position,
        })),
      )
      .execute()
    await tx
      .updateTable('ai_sessions')
      .where('id', '=', job.id)
      .set({
        state: 'AWAITING_REVIEW',
        version: sql<string>`version+1`,
        review,
        lease_until: null,
        expires_at: new Date(review.expires_at),
        updated_at: new Date(),
      })
      .execute()
  } catch (error) {
    if (!(error instanceof Problem || error instanceof ZodError || error instanceof SyntaxError)) throw error
    await fail(tx, row.id, reasonFor(error))
  }
}
