import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/service-knowledge-schema.js'
import type {
  ServiceMetrics,
  ServiceReport,
  ServiceReportQuery,
} from '../../contracts/src/service-knowledge.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { requireServiceAgent } from './service-access.js'
import { queryQueueSelection } from './service-queues.js'
import { issueVisible } from './permissions.js'

type Kind = 'OPEN' | 'RATING' | 'OPEN_ARTICLE' | 'ARTICLE' | 'FIRST_RESPONSE' | 'RESOLUTION'
type Entry = {
  request_id: string | null
  agent_id: string | null
  agent_name: string | null
  day: string
  kind: Kind
  amount: number
  value: number
}
type Bucket = { metrics: ServiceMetrics; score: number; positive: number }
function fresh(): Bucket {
  return {
    score: 0,
    positive: 0,
    metrics: {
      open: 0,
      responses: 0,
      average_rating: null,
      article_opens: 0,
      article_ratings: 0,
      article_positive_ratio: null,
      sla: {
        FIRST_RESPONSE: { completed: 0, timely: 0, ratio: null },
        RESOLUTION: { completed: 0, timely: 0, ratio: null },
      },
    },
  }
}
function include(bucket: Bucket, { kind, amount, value }: Entry) {
  const m = bucket.metrics
  switch (kind) {
    case 'OPEN':
      m.open += amount
      break
    case 'RATING':
      m.responses += amount
      bucket.score += value
      m.average_rating = bucket.score / m.responses
      break
    case 'OPEN_ARTICLE':
      m.article_opens += amount
      break
    case 'ARTICLE':
      m.article_ratings += amount
      bucket.positive += value
      m.article_positive_ratio = bucket.positive / m.article_ratings
      break
    default: {
      const cycles = m.sla[kind]
      cycles.completed += amount
      cycles.timely += value
      cycles.ratio = cycles.timely / cycles.completed
    }
  }
}

async function activity(
  tx: Tx,
  ctx: Context,
  project: string,
  input: ServiceReportQuery,
  selected?: string[],
) {
  const filter = selected ? sql`and sr.id=any(${selected}::uuid[])` : sql``
  const agent = input.agent_id ? sql`and i.assignee_id=${input.agent_id}::uuid` : sql``
  // Keep each event as a separate observation. Joining votes to all SLA
  // cycles would multiply both denominators for reopened requests.
  const unlinked = !(selected || input.agent_id)
  const { rows } = await sql<Entry>`with readable as materialized (
    select sr.id,sr.created_at,i.assignee_id as agent_id,u.name as agent_name,s.category
    from public.service_requests sr
    join public.issues i on i.tenant_id=sr.tenant_id and i.id=sr.issue_id
    join public.statuses s on s.id=i.status_id
    left join public.users u on u.id=i.assignee_id
    where sr.project_id=${project}::uuid and ${issueVisible(ctx)} ${filter} ${agent}
  ), events as (
    select id as request_id,created_at as at,'OPEN'::text as kind,1 as value from readable where category<>'DONE'
    union all
    select f.request_id,f.created_at,'RATING',f.score from public.request_ratings f join readable r on r.id=f.request_id
    union all
    select c.request_id,c.finished_at,c.metric,(c.breached_at is null)::int from public.sla_cycles c
      join readable r on r.id=c.request_id where c.finished_at is not null
    union all
    select v.request_id,v.created_at,'OPEN_ARTICLE',1 from public.article_opens v
      join public.article_revisions rev on rev.id=v.revision_id join public.knowledge_articles a on a.id=rev.article_id
      where a.project_id=${project}::uuid
    union all
    select v.request_id,v.created_at,'ARTICLE',v.helpful::int from public.article_ratings v
      join public.article_revisions rev on rev.id=v.revision_id join public.knowledge_articles a on a.id=rev.article_id
      where a.project_id=${project}::uuid
  )
  select e.request_id,r.agent_id,r.agent_name,(e.at at time zone ${ctx.timezone})::date as day,e.kind,
    count(*)::int as amount,sum(e.value)::float8 as value
  from events e left join readable r on r.id=e.request_id
  where (r.id is not null or (${unlinked}::boolean and e.request_id is null))
    and e.at >= (${input.from}::date::timestamp at time zone ${ctx.timezone})
    and e.at < ((${input.to}::date+1)::timestamp at time zone ${ctx.timezone})
  group by 1,2,3,4,5 order by 4,1,5`.execute(tx)
  return rows
}

export async function serviceReport(
  tx: Tx,
  ctx: Context,
  project: string,
  input: ServiceReportQuery,
): Promise<ServiceReport> {
  await requireServiceAgent(tx, ctx, project)
  if (input.from > input.to) invalid('to', 'BEFORE_START')
  const group_by = input.group_by ?? 'QUEUE'
  const queueMap = new Map<string, string[]>()
  const groups = new Map<string | null, { id: string | null; label: string; bucket: Bucket }>()
  function group(id: string | null, label: string) {
    let existing = groups.get(id)
    if (!existing) {
      existing = { id, label, bucket: fresh() }
      groups.set(id, existing)
    }
    return existing.bucket
  }
  let selected: string[] | undefined
  if (group_by === 'QUEUE' || input.queue_id) {
    let q = tx
      .selectFrom('service_queues')
      .where('project_id', '=', project)
      .where('deleted_at', 'is', null)
      .select(['id', 'name'])
    if (input.queue_id) q = q.where('id', '=', input.queue_id)
    const queues = await q.orderBy('position').orderBy('id').execute()
    if (input.queue_id && !queues.length) throw new Problem('NOT_FOUND')
    const now = new Date()
    for (const queue of queues) {
      const ids = await queryQueueSelection(tx, ctx, queue.id, now)
      if (input.queue_id) selected = ids
      if (group_by !== 'QUEUE') continue
      group(queue.id, queue.name)
      for (const id of ids) {
        const membership = queueMap.get(id) ?? []
        membership.push(queue.id)
        queueMap.set(id, membership)
      }
    }
  }
  const total = fresh(),
    en = ctx.locale === 'en'
  for (const entry of await activity(tx, ctx, project, input, selected)) {
    include(total, entry)
    if (group_by === 'AGENT')
      include(group(entry.agent_id, entry.agent_name ?? (en ? 'Unassigned' : 'Без исполнителя')), entry)
    else if (group_by === 'DATE') include(group(entry.day, entry.day), entry)
    else {
      const membership = entry.request_id ? queueMap.get(entry.request_id) : null
      if (!membership?.length) include(group(null, en ? 'Outside queues' : 'Вне очередей'), entry)
      else for (const id of membership) include(groups.get(id)!.bucket, entry)
    }
  }
  return {
    from: input.from,
    to: input.to,
    timezone: ctx.timezone,
    group_by,
    total: total.metrics,
    groups: [...groups.values()].map(({ id, label, bucket }) => ({ id, label, metrics: bucket.metrics })),
  }
}
