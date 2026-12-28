import { Temporal } from '@js-temporal/polyfill'
import { sql, type Selectable } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import type {} from '../../db/src/subscription-schema.js'
import type {
  Subscription,
  SubscriptionInput,
  DigestDetails,
  FilterDigest,
} from '../../contracts/src/search.js'
import type { Context } from './context.js'
import { activeContext } from './context.js'
import { audit } from './audit.js'
import { checkVersion, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { filterVisible } from './filter-access.js'
import { getFilter } from './filters.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'
import { dateAt, scheduledInstant } from './time.js'

type Page = { limit?: number; cursor?: string }
type Record = Selectable<DB['filter_subscriptions']>
export function nextOccurrence(input: Pick<SubscriptionInput, 'schedule' | 'timezone'>, now: Date) {
  const { schedule, timezone } = input
  const first = Temporal.PlainDate.from(dateAt(now.toISOString(), timezone))
  for (let offset = 0; offset <= 7; offset++) {
    const date = first.add({ days: offset })
    if (!schedule.weekdays.includes(date.dayOfWeek)) continue
    const next = new Date(scheduledInstant(date.toString(), schedule.time, timezone))
    if (next > now) return next
  }
  throw new Problem('VALIDATION_ERROR')
}
function present(row: Record): Subscription {
  const { id, filter_id, schedule, recipient_id, timezone, send_empty, next_at, version } = row
  return {
    id,
    version: Number(version),
    filter_id,
    schedule,
    recipient_id,
    timezone,
    send_empty,
    next_at: next_at.toISOString(),
  }
}
async function record(tx: Tx, ctx: Context, row: Record, action: 'created' | 'deleted') {
  await audit(tx, ctx, { action: 'subscription.' + action, target_type: 'subscription', target_id: row.id })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'subscription',
    aggregate_id: row.id,
    aggregate_version: Number(row.version) + (action === 'deleted' ? 1 : 0),
    event_type: 'subscription.' + action,
    correlation_id: ctx.trace_id,
  })
}
export async function subscribe(tx: Tx, ctx: Context, filter_id: string, input: SubscriptionInput) {
  const { tenant_id } = ctx
  const { recipient_id, timezone, send_empty } = input
  const filter = await tx
    .selectFrom('filters')
    .select('owner_id')
    .where('id', '=', filter_id)
    .where(filterVisible(ctx))
    .forShare()
    .executeTakeFirst()
  if (!filter) throw new Problem('NOT_FOUND')
  if (recipient_id !== ctx.user_id) {
    if (filter.owner_id !== ctx.user_id) throw new Problem('FORBIDDEN')
    const receiver = await activeContext(tx, { ...ctx, user_id: recipient_id })
    if (receiver.role === 'customer') throw new Problem('NOT_FOUND')
    await getFilter(tx, receiver, filter_id)
  }
  const schedule = { time: input.schedule.time, weekdays: [...input.schedule.weekdays].sort() }
  const next_at = nextOccurrence(input, new Date())
  const row = await tx
    .insertInto('filter_subscriptions')
    .values({ tenant_id, recipient_id, filter_id, timezone, send_empty, schedule, next_at })
    .onConflict((c) => c.doNothing())
    .returningAll()
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  await record(tx, ctx, row, 'created')
  return present(row)
}
export async function listSubscriptions(
  tx: Tx,
  ctx: Context,
  filter_id: string,
  secret: string,
  params: Page,
) {
  const filter = await getFilter(tx, ctx, filter_id)
  const page = paging(ctx, secret, 'subscriptions/' + filter_id, params),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('filter_subscriptions')
    .selectAll()
    .where('filter_id', '=', filter_id)
    .$if(filter.owner_id !== ctx.user_id, (q) => q.where('recipient_id', '=', ctx.user_id))
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (r) => r.id)
}
export async function unsubscribe(tx: Tx, ctx: Context, id: string, version?: number) {
  const row = await tx
    .selectFrom('filter_subscriptions as s')
    .innerJoin('filters as saved', 'saved.id', 's.filter_id')
    .selectAll('s')
    .where('s.id', '=', id)
    .where((eb) => eb.or([eb('s.recipient_id', '=', ctx.user_id), eb('saved.owner_id', '=', ctx.user_id)]))
    .forUpdate('s')
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  await tx.deleteFrom('filter_subscriptions').where('id', '=', id).execute()
  await record(tx, ctx, row, 'deleted')
}

export function digestVisible(ctx: Context) {
  return sql<boolean>`(d.recipient_id=${ctx.user_id}::uuid and ${filterVisible(ctx, 'saved')}
  and (cardinality(d.issue_ids)=0 or exists(select from public.issues i
    where i.id=any(d.issue_ids) and i.tenant_id=d.tenant_id and ${issueVisible(ctx)})))`
}
function inbox(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('filter_digests as d')
    .innerJoin('filter_subscriptions as fs', 'fs.id', 'd.subscription_id')
    .innerJoin('filters as saved', 'saved.id', 'fs.filter_id')
    .where(digestVisible(ctx))
    .select(['d.id', 'd.scheduled_at', 'fs.timezone', 'fs.filter_id', 'saved.name as filter_name'])
}
function summary(row: Omit<FilterDigest, 'scheduled_at'> & { scheduled_at: Date }): FilterDigest {
  const { id, filter_id, filter_name, timezone, scheduled_at } = row
  return { id, filter_id, filter_name, timezone, scheduled_at: scheduled_at.toISOString() }
}
export async function listDigests(tx: Tx, ctx: Context, secret: string, params: Page) {
  const page = paging(ctx, secret, 'filter-digests', params)
  const after = page.position<{ at: string; id: string }>()
  let query = inbox(tx, ctx)
  if (after)
    query = query.where(sql<boolean>`(d.scheduled_at,d.id)<(${after.at}::timestamptz,${after.id}::uuid)`)
  const rows = await query
    .orderBy('d.scheduled_at', 'desc')
    .orderBy('d.id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(summary), (r) => ({ at: r.scheduled_at, id: r.id }))
}
export async function getDigest(tx: Tx, ctx: Context, id: string): Promise<DigestDetails> {
  const row = await inbox(tx, ctx)
    .where('d.id', '=', id)
    .select(
      sql<
        DigestDetails['issues']
      >`coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'key',i.key,'summary',i.summary) order by pos)
 from unnest(d.issue_ids) with ordinality as elem(id,pos)
 join public.issues i on i.id=elem.id and i.tenant_id=d.tenant_id where ${issueVisible(ctx)}),'[]'::jsonb)`.as(
        'issues',
      ),
    )
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return { ...summary(row), issues: row.issues }
}
