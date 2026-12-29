import { sql, type RawBuilder } from 'kysely'
import {
  defaultLayout,
  type ViewKind,
  type ViewQuery,
  type ViewLayout,
  type ViewItems,
  type ViewBucket,
  type ViewIssue,
  type ViewLayer,
} from '../../contracts/src/views.js'
import type { Tx } from '../../db/src/index.js'
import { boardFilterVisible } from './board-source.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { getFilter } from './filters.js'
import { paging } from './members.js'
import { issueVisible, requireProject } from './permissions.js'
import { projectedFields, selectedIssues } from './search.js'
import { dateAt } from './time.js'
import { getView } from './views.js'

type Source = {
  project_id: string
  kind: ViewKind
  layout: ViewLayout
  version?: number
  filter_id?: string | null
}
type Fragment = RawBuilder<unknown>
type Event = ViewItems['events'][number]

function conditions(q: ViewQuery, kind: ViewKind, today: string) {
  if (!!q.from !== !!q.to || (q.from && q.to && q.from > q.to)) invalid('from', 'DATE_RANGE')
  if ((q.dimension && !q.value) || (!q.dimension && q.value)) invalid('dimension', 'INCOMPLETE')
  if (q.dimension && kind !== 'SUMMARY') invalid('dimension')
  switch (q.dimension) {
    case 'ASSIGNEE':
      return sql`coalesce(i.assignee_id::text,'UNASSIGNED')=${q.value}`
    case 'PRIORITY':
      return sql`i.priority_id::text=${q.value}`
    case 'CATEGORY':
      return sql`s.category=${q.value}`
    case 'DUE':
      return sql`i.due_date::text=${q.value} and i.due_date between ${today}::date and ${today}::date+6`
  }
  return sql`true`
}
function calendarScope(scope: Fragment, q: ViewQuery) {
  if (!q.from || !q.to) return scope
  // Both endpoints are inclusive. A missing endpoint denotes a single day.
  return sql`select m.id,m.position from (${scope}) m join public.issues i on i.id=m.id
    where ((i.start_date is null and i.due_date is null) or
     (coalesce(i.start_date,i.due_date)<=${q.to}::date and coalesce(i.due_date,i.start_date)>=${q.from}::date))`
}
function order(layout: ViewLayout) {
  const group = {
    NONE: null,
    ASSIGNEE: sql`assignee.name,i.assignee_id`,
    STATUS: sql`s.position,s.id`,
    PRIORITY: sql`pr.position,pr.id`,
    CATEGORY: sql`s.category`,
  }[layout.group_by]
  const sort = {
    FILTER: sql`m.position`,
    KEY: sql`split_part(i.key,'-',2)::bigint`,
    SUMMARY: sql`i.summary`,
    PRIORITY: sql`pr.position`,
    START: sql`i.start_date`,
    DUE: sql`i.due_date`,
    UPDATED: sql`i.updated_at`,
  }[layout.sort_by]
  return sql`${group ? sql`${group},` : sql``}${sort} ${layout.direction === 'ASC' ? sql`ASC` : sql`DESC`} nulls last,i.id`
}
async function layers(tx: Tx, ctx: Context, source: Source, q: ViewQuery) {
  const { layout, project_id } = source
  const parts: Fragment[] = []
  if (q.releases === undefined ? layout.releases : q.releases === 'true')
    parts.push(sql`select r.id,r.name,'RELEASE' as kind,coalesce(r.start_date,r.target_date) as first_day,
    coalesce(r.target_date,r.start_date) as last_day from public.releases r
    where r.project_id=${project_id}::uuid and r.archived_at is null and r.deleted_at is null`)
  if (q.sprints === undefined ? layout.sprints : q.sprints === 'true')
    parts.push(sql`select s.id,s.name,'SPRINT' as kind,(s.starts_at at time zone ${ctx.timezone})::date as first_day,
    ((s.ends_at-interval '1 microsecond') at time zone ${ctx.timezone})::date as last_day from public.sprints s
    join public.boards b on b.id=s.board_id and b.tenant_id=s.tenant_id
    where b.home_project_id=${project_id}::uuid and s.starts_at is not null and ${boardFilterVisible(ctx)}`)
  if (!parts.length) return []
  const result =
    await sql<ViewLayer>`select id,name,kind,first_day::text as "from",last_day::text as "to" from (${sql.join(parts, sql` union all `)}) l
   where first_day is not null ${q.from ? sql`and first_day<=${q.to}::date and last_day>=${q.from}::date` : sql``}
   order by first_day,last_day,id`.execute(tx)
  return result.rows
}
async function overview(tx: Tx, scope: Fragment, today: string) {
  const { rows } = await sql<ViewBucket>`with visible as (${scope})
    select facet.dimension,facet.value,facet.name,count(*)::int as count
    from visible v join public.issues i on i.id=v.id
    join public.statuses s on s.id=i.status_id join public.priorities p on p.id=i.priority_id
    left join public.users u on u.id=i.assignee_id
    cross join lateral (values
      ('ASSIGNEE',coalesce(i.assignee_id::text,'UNASSIGNED'),coalesce(u.name,'')),
      ('PRIORITY',p.id::text,p.name),
      ('CATEGORY',s.category,s.category),
      ('DUE',case when i.due_date between ${today}::date and ${today}::date+6 then i.due_date::text end,i.due_date::text)
    ) as facet(dimension,value,name)
    where facet.value is not null group by 1,2,3 order by 1,4 desc,3,2`.execute(tx)
  // No comment bodies, internal activity or links to an unverified endpoint.
  const events = await sql<Event>`with visible as (${scope})
    select e.id,i.id as issue_id,i.key,i.summary,e.kind,
       to_char(e.occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at
    from visible v join public.issues i on i.id=v.id join public.issue_changes e on e.issue_id=i.id and e.tenant_id=i.tenant_id
    where e.kind in ('issue.created','issue.updated','issue.transitioned','issue.converted','issue.moved','issue.releases','issue.restored')
    order by e.occurred_at desc,e.id limit 12`.execute(tx)
  return { buckets: rows, events: events.rows }
}

async function items(tx: Tx, ctx: Context, secret: string, source: Source, q: ViewQuery) {
  const { project_id, layout, kind } = source
  const project = await requireProject(tx, ctx, project_id)
  if (project.archived_at) throw new Problem('CONFLICT')
  const filter = source.filter_id ? await getFilter(tx, ctx, source.filter_id) : null
  const page = paging(ctx, secret, 'view.items', {
    ...q,
    source,
    filter_version: filter?.version,
    zone: ctx.timezone,
  })
  const position = page.position<{ n: number; instant: string }>()
  const instant = position?.instant ?? new Date().toISOString()
  const today = dateAt(instant, ctx.timezone)
  const jql = filter?.jql ?? layout.jql
  const selection = jql
    ? await selectedIssues(tx, ctx, jql, instant, project_id)
    : sql`select i.id,row_number() over(order by i.updated_at desc,i.id) as position
       from public.issues i where i.project_id=${project_id}::uuid and ${issueVisible(ctx)}`
  const { projection, sources } = projectedFields(ctx, ['summary', 'type', 'status', 'assignee', 'priority'])
  const where = conditions(q, kind, today)
  const scope = calendarScope(selection, q)
  const timeline = kind === 'TIMELINE'
  const { rows } = await sql<
    Pick<ViewIssue, 'id' | 'key' | 'version' | 'start_date' | 'due_date' | 'points' | 'blocks'> & {
      n: number
      total: number
      fields: Pick<ViewIssue, 'summary' | 'status' | 'priority' | 'assignee' | 'type'>
    }
  >`
    with authorized as (${scope}), matched as materialized (
      select i.id,row_number() over(order by ${order(layout)})::int as n
      from authorized m join public.issues i on i.id=m.id ${sources}
      where ${where}
    ), section as (select id,n from matched where n>${position?.n ?? 0} order by n limit ${page.size + 1})
    select i.id,i.key,i.version::float8 as version,i.start_date::text,i.due_date::text,i.points::float8,
       x.n,(select count(*)::int from matched) as total,${projection} as fields,
       ${
         timeline
           ? sql`array(select edge.target_id from public.issue_links edge join matched dest on dest.id=edge.target_id
           where edge.source_id=i.id and edge.tenant_id=i.tenant_id and edge.kind='BLOCKS' order by edge.target_id)`
           : sql`array[]::uuid[]`
       } as blocks
    from section x join public.issues i on i.id=x.id ${sources} order by x.n`.execute(tx)
  const result = page.finish(rows, (r) => ({ n: r.n, instant }))
  const data = result.data.map(({ id, key, version, start_date, due_date, points, blocks, fields }) => ({
    id,
    key,
    version,
    start_date,
    due_date,
    points,
    blocks,
    ...fields,
  }))
  const summary =
    kind === 'SUMMARY' && !position && !q.dimension
      ? await overview(tx, scope, today)
      : { buckets: [], events: [] }
  const calendar = kind === 'CALENDAR' || kind === 'TIMELINE'
  return {
    ...result,
    data,
    total: rows[0]?.total ?? 0,
    today,
    ...summary,
    layers: calendar && !position ? await layers(tx, ctx, source, q) : [],
  } satisfies ViewItems
}
export async function viewItems(tx: Tx, ctx: Context, secret: string, id: string, q: ViewQuery) {
  return items(tx, ctx, secret, await getView(tx, ctx, id), q)
}
export async function projectItems(
  tx: Tx,
  ctx: Context,
  secret: string,
  project_id: string,
  { kind, ...q }: ViewQuery & { kind: ViewKind },
) {
  return items(
    tx,
    ctx,
    secret,
    {
      project_id,
      kind,
      layout: { ...defaultLayout, releases: q.releases === 'true', sprints: q.sprints === 'true' },
    },
    q,
  )
}
