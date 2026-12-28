import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { QueueRow } from '../../db/src/service-sla-schema.js'
import type {
  QueueRequest,
  QueueRequestQuery,
  QueueRequests,
  SlaCycle,
} from '../../contracts/src/service-queues.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { paging } from './members.js'
import { issueVisible } from './permissions.js'
import { projectedFields, selectedIssues } from './search.js'
import { readCycles } from './sla-cycles.js'

type Projection = Pick<QueueRequest, 'summary' | 'status' | 'priority' | 'assignee' | 'created' | 'updated'>
const fields = ['summary', 'status', 'priority', 'assignee', 'created', 'updated'] as const
const order = {
  key: sql`i.key`,
  summary: sql`i.summary`,
  priority: sql`(select position from public.priorities where id=i.priority_id)`,
  status: sql`(select position from public.statuses where id=i.status_id)`,
  assignee: sql`(select name from public.users where id=i.assignee_id)`,
  created: sql`i.created_at`,
  updated: sql`i.updated_at`,
  jql: sql`matched.position`,
}

function matches(filter: NonNullable<QueueRow['sla']>, cycle: SlaCycle) {
  return (
    (!filter.metric || cycle.metric === filter.metric) &&
    (!filter.state || (filter.state === 'BREACHED' ? cycle.breached : filter.state === cycle.state)) &&
    (filter.remaining_min === undefined || cycle.remaining_seconds >= filter.remaining_min) &&
    (filter.remaining_max === undefined || cycle.remaining_seconds <= filter.remaining_max)
  )
}

async function selection(tx: Tx, actor: Context, queue: QueueRow, now: Date) {
  if (queue.jql) return selectedIssues(tx, actor, queue.jql, now.toISOString(), queue.project_id)
  return sql`select i.id, i.tenant_id, i.project_id, row_number() over(order by i.id) as position
    from public.issues i where i.project_id=${queue.project_id}::uuid and ${issueVisible(actor)}`
}

function byTime(now: Date) {
  // Достаточно срока и сохранённой даты первой секунды нарушения.
  // Отказ таймера не меняет порядок очереди и не задерживает фильтр.
  return sql`left join lateral (
    select bool_or(c.breached_at is not null or coalesce(c.next_check_at<=${now},false)) as breached,
      min(c.due_at) filter(where c.state='RUNNING') as deadline
    from (
      select distinct on(metric) state,breached_at,due_at,next_check_at from public.sla_cycles
      where tenant_id=r.tenant_id and request_id=r.id order by metric,cycle_no desc
    ) c
  ) clock on true`
}

export async function visibleQueueIds(
  tx: Tx,
  actor: Context,
  queue: QueueRow,
  now: Date,
  params?: QueueRequestQuery,
) {
  const visible = await selection(tx, actor, queue, now)
  const sort = params ? (params.sort ?? 'sla') : 'jql'
  const direction = params?.direction === 'desc' ? sql`desc` : sql`asc`
  const by =
    sort === 'sla'
      ? sql`case when clock.breached then 0 when clock.deadline is not null then 1 else 2 end ${direction},
      case when not clock.breached then clock.deadline end ${direction} nulls last`
      : sql`${order[sort]} ${direction} nulls last`
  const escaped = '%' + (params?.q ?? '').replace(/[!%_]/g, '!$&') + '%'
  const where = params?.q
    ? sql`where lower((i.key || ' ' || i.summary) collate pg_catalog."pg_c_utf8")
    like lower(${escaped}::text collate pg_catalog."pg_c_utf8") escape '!'`
    : sql``
  const { rows } = await sql<{ id: string }>`with matched as (${visible})
    select r.id from matched join public.service_requests r
      on r.tenant_id=matched.tenant_id and r.project_id=matched.project_id and r.issue_id=matched.id
      join public.issues i on i.tenant_id=r.tenant_id and i.id=r.issue_id
      ${sort === 'sla' ? byTime(now) : sql``}
      ${where}
      order by ${by},r.id`.execute(tx)
  const ids = rows.map((item) => item.id)
  const filter = queue.sla
  if (!filter) return ids
  const cycles = await readCycles(tx, ids, now)
  return ids.filter((id) => cycles.get(id)?.some((c) => matches(filter, c)))
}

export async function queueCount(tx: Tx, actor: Context, queue: QueueRow, now: Date) {
  if (queue.sla) return (await visibleQueueIds(tx, actor, queue, now)).length
  const visible = await selection(tx, actor, queue, now)
  const { rows } = await sql<{ count: number }>`with matched as (${visible})
    select count(*)::int as count from matched join public.service_requests r
      on r.tenant_id=matched.tenant_id and r.project_id=matched.project_id and r.issue_id=matched.id`.execute(
    tx,
  )
  return rows[0]!.count
}

export async function queuePage(
  tx: Tx,
  actor: Context,
  secret: string,
  queue: QueueRow,
  params: QueueRequestQuery,
  now: Date,
): Promise<QueueRequests> {
  const page = paging(actor, secret, 'service.queueRequests', {
    ...params,
    queue_id: queue.id,
    queue_version: queue.version,
    zone: actor.timezone,
  })
  const cursor = page.position<string>()
  const ids = await visibleQueueIds(tx, actor, queue, now, params)
  const previous = cursor ? ids.indexOf(cursor) : -1
  if (cursor && previous < 0) throw new Problem('CURSOR_INVALID')
  const result = page.finish(ids.slice(previous + 1, previous + page.size + 2), (item) => item)
  const cycles = await readCycles(tx, result.data, now)
  const { sources, projection } = projectedFields(actor, [...fields])
  const { rows } = await sql<{
    id: string
    issue_id: string
    key: string
    channel: string
    fields: Projection
  }>`
    select r.id,i.id as issue_id,i.key,r.channel,${projection} as fields
    from unnest(${result.data}::uuid[]) with ordinality item(id,n)
    join public.service_requests r on r.id=item.id
    join public.issues i on i.tenant_id=r.tenant_id and i.id=r.issue_id ${sources}
    where ${issueVisible(actor)} order by item.n`.execute(tx)
  return {
    ...result,
    total: ids.length,
    data: rows.map(({ fields, ...item }) => ({ ...item, ...fields, cycles: cycles.get(item.id) ?? [] })),
  }
}
