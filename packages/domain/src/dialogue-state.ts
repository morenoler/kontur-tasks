import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/portal-dialogue-schema.js'
import type { Tx, DB } from '../../db/src/index.js'
import type { DialogueReason, DialogueReceipt } from '../../contracts/src/portal-dialogues.js'
import type { Context } from './context.js'
import { requirePortal } from './service-access.js'
import { Problem } from './errors.js'

export type Dialogue = Selectable<DB['service_dialogues']>
export type MessageRow = Selectable<DB['service_dialogue_turns']>
export const increment = () => ({ version: sql<string>`version+1`, updated_at: new Date() })
export const receipt = (row: Pick<Dialogue, 'id' | 'state' | 'version'>): DialogueReceipt => ({
  id: row.id,
  state: row.state,
  version: Number(row.version),
})
export const activeStates = ['QUEUED', 'RUNNING', 'ANSWERED'] as const
export const waiting = ['QUEUED', 'RUNNING'] as const

export async function ownDialogue(tx: Tx, ctx: Context, slug: string, id: string, lock = false) {
  const portal = await requirePortal(tx, ctx, slug)
  const row = await tx
    .selectFrom('service_dialogues')
    .selectAll()
    .where('id', '=', id)
    .where('portal_id', '=', portal.id)
    .where('customer_id', '=', ctx.user_id)
    .where((e) => e.or([e('purge_after', '>', new Date()), e('state', '=', 'TRANSFERRED')]))
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

export function review(reason: DialogueReason) {
  return { state: 'REVIEW' as const, reason, deadline: null }
}
export async function stopAnswer(tx: Tx, id: string, reason: DialogueReason) {
  const row = await tx
    .updateTable('service_dialogues')
    .where('id', '=', id)
    .where('state', 'in', activeStates)
    .set({ ...increment(), ...review(reason) })
    .returningAll()
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('service_dialogue_turns')
    .where('dialogue_id', '=', id)
    .where('position', '=', row.turn_count)
    .set({ candidate_ids: [] })
    .execute()
  return row
}

export async function resetDialogues(tx: Tx, retentionHours?: number) {
  await tx
    .updateTable('service_dialogues')
    .where('state', 'in', activeStates)
    .set({ ...increment(), ...review('UNAVAILABLE') })
    .execute()
  if (retentionHours !== undefined) {
    const earlier = sql<Date>`created_at+${retentionHours} * interval '1 hour'`
    await tx
      .updateTable('service_dialogues')
      .where('purge_after', '>', earlier)
      .set({ purge_after: earlier })
      .execute()
  }
  await purgeTurns(tx, new Date())
}

async function purgeTurns(tx: Tx, now: Date) {
  // Only the link and stable identity have a life beyond the text retention window.
  await tx
    .deleteFrom('service_dialogues')
    .where('purge_after', '<=', now)
    .where('state', '!=', 'TRANSFERRED')
    .execute()
  await tx
    .deleteFrom('service_dialogue_turns')
    .where(
      'dialogue_id',
      'in',
      tx.selectFrom('service_dialogues').where('purge_after', '<=', now).select('id'),
    )
    .execute()
}

export async function expireDialogues(tx: Tx, now: Date) {
  await tx
    .updateTable('service_dialogues')
    .where('state', 'in', waiting)
    .where('deadline', '<=', now)
    .set({ ...increment(), ...review('UNAVAILABLE') })
    .execute()
  await purgeTurns(tx, now)
}
