import { sql } from 'kysely'
import type {} from '../../db/src/ai-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { AiReport } from '../../contracts/src/ai-sessions.js'
import { type Context, requireManager } from './context.js'
import { Problem } from './errors.js'
import { changeQuota } from './features.js'
import type { ActivePolicy } from './ai-settings.js'
import type { TokenCount } from './ai-provider.js'

type Tenant = Pick<Context, 'tenant_id'>
const today = sql<Date>`date_trunc('day',now(),'UTC')`
async function todayCount(tx: Tx, ctx: Tenant) {
  const record = await tx
    .selectFrom('ai_usage')
    .where('tenant_id', '=', ctx.tenant_id)
    .where('created_at', '>=', today)
    .select(sql<number>`count(*)::int`.as('requests'))
    .executeTakeFirstOrThrow()
  return record.requests
}

export async function reserveRequest(
  tx: Tx,
  ctx: Tenant,
  active: ActivePolicy,
  request_id: string,
  channel: 'WORKSPACE' | 'PORTAL',
) {
  // One row lock serializes concurrent consumers of the last daily slot.
  const row = await tx
    .selectFrom('ai_settings')
    .select('version')
    .where('id', '=', active.settings_id)
    .where('enabled', '=', true)
    .forNoKeyUpdate()
    .executeTakeFirst()
  if (!row || Number(row.version) !== active.version) throw new Problem('CONFLICT')
  const { policy } = active
  if ((await todayCount(tx, ctx)) >= policy.daily_requests) throw new Problem('QUOTA_EXCEEDED')
  const charged = await changeQuota(tx, ctx, 'AI_REQUESTS', 1, 'ai.' + request_id)
  if (!charged) throw new Problem('KEY_REUSED')
  await tx
    .insertInto('ai_usage')
    .values({
      tenant_id: ctx.tenant_id,
      request_id,
      channel,
      model: policy.model,
      ...policy.pricing,
    })
    .execute()
}

export async function recordUsage(tx: Tx, requestId: string, counts?: TokenCount) {
  if (!counts) return
  // A late bill is still real, even if the user cancelled while the provider
  // was working. Never copy output or a partial proposal into this ledger.
  await tx
    .updateTable('ai_usage')
    .set({ ...counts, metered_at: new Date(), updated_at: new Date(), version: sql<string>`version+1` })
    .where('request_id', '=', requestId)
    .where('metered_at', 'is', null)
    .execute()
}

async function dialogCount(tx: Tx, ctx: Tenant) {
  const result = await tx
    .selectFrom('ai_dialog_charges')
    .where('tenant_id', '=', ctx.tenant_id)
    .where('created_at', '>=', sql<Date>`date_trunc('month',now(),'UTC')`)
    .select(sql<number>`count(*)::int`.as('total'))
    .executeTakeFirstOrThrow()
  return result.total
}

export async function chargeDialogue(tx: Tx, ctx: Tenant, active: ActivePolicy, dialog_id: string) {
  const row = await tx
    .selectFrom('ai_settings')
    .select('version')
    .where('id', '=', active.settings_id)
    .where('enabled', '=', true)
    .forNoKeyUpdate()
    .executeTakeFirst()
  if (!row || Number(row.version) !== active.version) return false
  const charged = await tx
    .selectFrom('ai_dialog_charges')
    .where('dialog_id', '=', dialog_id)
    .select('id')
    .executeTakeFirst()
  if (charged) return true
  if ((await dialogCount(tx, ctx)) >= active.policy.monthly_dialogs) return false
  await tx.insertInto('ai_dialog_charges').values({ tenant_id: ctx.tenant_id, dialog_id }).execute()
  return true
}

export async function usageReport(tx: Tx, ctx: Context): Promise<AiReport> {
  requireManager(ctx)
  const day = sql<string>`(created_at at time zone 'UTC')::date`
  const data = await tx
    .selectFrom('ai_usage')
    .where('tenant_id', '=', ctx.tenant_id)
    .where('created_at', '>=', sql<Date>`${today} - interval '720 hours'`)
    .select([
      day.as('day'),
      'model',
      'currency',
      sql<number>`count(*)::int`.as('requests'),
      sql<number>`count(metered_at)::int`.as('metered'),
      sql<number>`coalesce(sum(input_tokens),0)::float8`.as('input_tokens'),
      sql<number>`coalesce(sum(output_tokens),0)::float8`.as('output_tokens'),
      sql<string>`(coalesce(sum(input_tokens::numeric*input_per_million+
   output_tokens::numeric*output_per_million),0)*0.000001)::text`.as('cost'),
    ])
    .groupBy([day, 'model', 'currency'])
    .orderBy(day, 'desc')
    .orderBy('model')
    .orderBy('currency')
    .execute()
  return { data, daily_requests: await todayCount(tx, ctx), monthly_dialogs: await dialogCount(tx, ctx) }
}
