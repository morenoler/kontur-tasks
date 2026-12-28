import { sql, type ExpressionBuilder } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type { AiFailure } from '../../contracts/src/ai-model.js'
import { resetDialogues, expireDialogues } from './dialogue-state.js'

export const finishedValues = () => ({
  request: null,
  review: null,
  lease_until: null,
  expires_at: null,
  updated_at: new Date(),
  version: sql<string>`version+1`,
})

type Filter = (
  eb: ExpressionBuilder<DB, 'ai_sessions'>,
) => ReturnType<ExpressionBuilder<DB, 'ai_sessions'>['and']>
async function failMatching(tx: Tx, reason: AiFailure, filter: Filter) {
  const expired = tx
    .updateTable('ai_sessions')
    .where('state', 'in', ['CREATED', 'RUNNING', 'AWAITING_REVIEW'])
    .where(filter)
    .set({ ...finishedValues(), state: 'FAILED', failure: reason })
    .returning('id')
  const cleared = await tx
    .with('expired', () => expired)
    .updateTable('ai_proposals')
    .where('session_id', 'in', (e) => e.selectFrom('expired').select('id'))
    .where('action', 'is not', null)
    .set({ action: null, updated_at: new Date() })
    .executeTakeFirst()
  return Number(cleared.numUpdatedRows)
}

export async function suspendInference(tx: Tx) {
  // A temporary profile change must not restart queued work on reactivation.
  // Preserve already reviewed history and the original retention deadlines.
  await failMatching(tx, 'UNAVAILABLE', (e) => e('state', 'in', ['CREATED', 'RUNNING']))
}

export async function resetPending(tx: Tx, retentionHours?: number) {
  // Revocation discards generated content immediately. A new retention rule
  // may shorten, but must never extend, the original storage permission.
  await failMatching(tx, 'UNAVAILABLE', (e) => e.and([]))
  await resetDialogues(tx, retentionHours)
  if (retentionHours !== undefined) {
    const shortened = sql<Date>`created_at+${retentionHours} * interval '1 hour'`
    await tx
      .updateTable('ai_sessions')
      .where('purge_after', '>', shortened)
      .set({ purge_after: shortened })
      .execute()
  }
}

export async function expireAi(tx: Tx, now: Date) {
  await failMatching(tx, 'INTERRUPTED', (e) =>
    e.and([e('state', '=', 'RUNNING'), e('lease_until', '<=', now)]),
  )
  await failMatching(tx, 'EXPIRED', (e) =>
    e.and([e('state', '=', 'AWAITING_REVIEW'), e('expires_at', '<=', now)]),
  )
  await tx.deleteFrom('ai_sessions').where('purge_after', '<=', now).execute()
  await expireDialogues(tx, now)
  // Billing aggregates cover today and the previous 30 UTC days. They contain
  // no source text. A dialogue already closed can never reserve a second slot.
  const start = new Date(now)
  start.setUTCHours(0, 0, 0, 0)
  start.setUTCDate(start.getUTCDate() - 30)
  await tx.deleteFrom('ai_usage').where('created_at', '<', start).execute()
  await tx
    .deleteFrom('ai_dialog_charges')
    .where('created_at', '<', new Date(now.getTime() - 32 * 86400000))
    .execute()
}
