import type { Tx } from '../../db/src/index.js'
import type { GroupRow } from '../../db/src/ops-incident-schema.js'
import type {
  AlertGroup,
  IncidentSummary,
  Incident,
  OpsWorkspace,
  WorkspaceQuery,
  OpsProblem,
} from '../../contracts/src/ops-incidents.js'
import type { Context } from './context.js'
import { sql } from 'kysely'
import { issueVisible, requireIssue } from './permissions.js'
import { paging } from './members.js'
import { Problem } from './errors.js'
import { getOpsService, requireOpsService } from './ops-services.js'
import { incidentTimeline } from './ops-timeline.js'

function alerts(tx: Tx, ctx: Context) {
  return tx.selectFrom('alert_groups as g').selectAll('g')
    .where(sql<boolean>`(g.incident_id is null or exists(
 select from public.incident_details d join public.issues i on i.id=d.issue_id
 where d.tenant_id=g.tenant_id and d.id=g.incident_id and ${issueVisible(ctx)}))`)
}

function groupSummary(r: GroupRow): AlertGroup {
  const {
    id,
    version,
    service_id,
    fingerprint,
    severity,
    summary,
    first_at,
    last_at,
    recovered_at,
    incident_id,
    event_count,
  } = r
  return {
    id,
    version: Number(version),
    service_id,
    fingerprint,
    severity,
    summary,
    first_at: first_at.toISOString(),
    last_at: last_at.toISOString(),
    recovered_at: recovered_at?.toISOString() ?? null,
    incident_id,
    event_count,
  }
}
function incidents(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('incident_details as d')
    .innerJoin('issues as i', 'i.id', 'd.issue_id')
    .leftJoin('users as u', 'u.id', 'd.acknowledged_by')
    .selectAll('d')
    .select(['u.name', 'i.key', 'i.summary'])
    .where(issueVisible(ctx))
}
type Details = Awaited<ReturnType<ReturnType<typeof incidents>['executeTakeFirstOrThrow']>>
function summary(d: Details): IncidentSummary {
  const {
    id,
    version,
    service_id,
    issue_id,
    key,
    severity,
    started_at,
    acknowledged_at,
    acknowledged_by,
    recovered_at,
    closed_at,
  } = d
  return {
    id,
    version: Number(version),
    service_id,
    issue: { id: issue_id, key, summary: d.summary },
    severity,
    state: closed_at ? 'CLOSED' : recovered_at ? 'RECOVERED' : acknowledged_at ? 'ACKNOWLEDGED' : 'DETECTED',
    started_at: started_at.toISOString(),
    acknowledged_at: acknowledged_at?.toISOString() ?? null,
    acknowledged_by: acknowledged_by && d.name ? { id: acknowledged_by, name: d.name } : null,
    recovered_at: recovered_at?.toISOString() ?? null,
    closed_at: closed_at?.toISOString() ?? null,
  }
}

function problems(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('problem_details as p')
    .innerJoin('issues as i', 'i.id', 'p.issue_id')
    .selectAll('p')
    .select([
      'i.key',
      'i.summary',
      sql<
        OpsProblem['incidents']
      >`coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'key',linked.key,'summary',linked.summary) order by d.created_at,d.id)
   from public.problem_incidents x join public.incident_details d on d.id=x.incident_id
   join public.issues linked on linked.id=d.issue_id where x.tenant_id=p.tenant_id and x.problem_id=p.id and ${issueVisible(ctx, 'linked')}),'[]'::jsonb)`.as(
        'incidents',
      ),
    ])
    .where(issueVisible(ctx))
}
type ProblemData = Awaited<ReturnType<ReturnType<typeof problems>['executeTakeFirstOrThrow']>>
function problemSummary(p: ProblemData): OpsProblem {
  const { id, version, service_id, issue_id, key, summary, root_cause, workaround, closed_at, incidents } = p
  return {
    id,
    version: Number(version),
    service_id,
    issue: { id: issue_id, key, summary },
    root_cause,
    workaround,
    closed: !!closed_at,
    incidents,
  }
}

export async function problemView(tx: Tx, ctx: Context, id: string): Promise<OpsProblem> {
  const p = await problems(tx, ctx).where('p.id', '=', id).executeTakeFirst()
  if (!p) throw new Problem('NOT_FOUND')
  await requireOpsService(tx, ctx, p.service_id)
  return problemSummary(p)
}
export async function incidentView(tx: Tx, ctx: Context, id: string): Promise<Incident> {
  const d = await incidents(tx, ctx).where('d.id', '=', id).executeTakeFirst()
  if (!d) throw new Problem('NOT_FOUND')
  const service = await getOpsService(tx, ctx, d.service_id)
  const grant = await requireIssue(tx, ctx, d.issue_id)
  const groups = await alerts(tx, ctx)
    .where('g.incident_id', '=', id)
    .orderBy('g.created_at')
    .orderBy('g.id')
    .execute()
  const actions = await tx
    .selectFrom('incident_actions as a')
    .innerJoin('issues as i', 'i.id', 'a.issue_id')
    .innerJoin('users as o', 'o.id', 'a.owner_id')
    .select(['a.id', 'a.due_date', 'a.owner_id', 'o.name', 'i.id as issue_id', 'i.key', 'i.summary'])
    .where('a.incident_id', '=', id)
    .where(issueVisible(ctx))
    .orderBy('a.due_date')
    .orderBy('a.id')
    .execute()
  const requests = await tx
    .selectFrom('incident_requests as l')
    .innerJoin('service_requests as sr', 'sr.id', 'l.request_id')
    .innerJoin('issues as i', 'i.id', 'sr.issue_id')
    .select(['sr.id', 'i.key', 'sr.public_summary as summary'])
    .where('l.incident_id', '=', id)
    .where(issueVisible(ctx))
    .orderBy('i.key')
    .execute()
  const related = await tx
    .selectFrom('problem_incidents as l')
    .innerJoin('problem_details as p', 'p.id', 'l.problem_id')
    .innerJoin('issues as i', 'i.id', 'p.issue_id')
    .select(['p.id', 'i.key', 'i.summary'])
    .where('l.incident_id', '=', id)
    .where(issueVisible(ctx))
    .orderBy('i.key')
    .execute()
  return {
    ...summary(d),
    can_respond: service.can_respond && grant.permissions.includes('incident.respond') && !d.closed_at,
    groups: groups.map(groupSummary),
    requests,
    problems: related,
    actions: actions.map(({ id, due_date, owner_id, name, issue_id, key, summary }) => ({
      id,
      due_date,
      issue: { id: issue_id, key, summary },
      owner: { id: owner_id, name },
    })),
    review: {
      timeline: d.timeline ?? '',
      lessons: d.lessons ?? '',
      no_actions_reason: d.no_actions_reason ?? '',
    },
    events: await incidentTimeline(tx, ctx, d),
  }
}
export async function opsWorkspace(
  tx: Tx,
  ctx: Context,
  secret: string,
  service_id: string,
  input: WorkspaceQuery,
): Promise<OpsWorkspace> {
  const service = await getOpsService(tx, ctx, service_id)
  const page = (section: string) =>
    paging(ctx, secret, 'ops/' + service_id + '/' + section, {
      ...input,
      section,
      cursor: (input.section ?? 'groups') === section ? input.cursor : undefined,
    })
  const g = page('groups'),
    d = page('incidents'),
    p = page('problems')
  type Cursor = { id: string; time: string }
  const cg = g.position<Cursor>(),
    cd = d.position<Cursor>(),
    cp = p.position<Cursor>()
  const pending = input.include_closed !== 'true'
  const stamp = (alias: string, key: string) =>
    sql<string>`to_char(${sql.ref(alias + '.' + key)} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
      'stamp',
    )
  const openGroups = await alerts(tx, ctx)
    .select(stamp('g', 'last_at'))
    .where('g.service_id', '=', service_id)
    .$if(pending, (q) => q.where('g.recovered_at', 'is', null))
    .$if(!!cg, (q) => q.where(sql<boolean>`(g.last_at,g.id)<(${cg?.time}::timestamptz,${cg?.id}::uuid)`))
    .orderBy('g.last_at', 'desc')
    .orderBy('g.id', 'desc')
    .limit(g.size + 1)
    .execute()
  const active = await incidents(tx, ctx)
    .select(stamp('d', 'started_at'))
    .where('d.service_id', '=', service_id)
    .$if(pending, (q) => q.where('d.closed_at', 'is', null))
    .$if(!!cd, (q) => q.where(sql<boolean>`(d.started_at,d.id)<(${cd?.time}::timestamptz,${cd?.id}::uuid)`))
    .orderBy('d.started_at', 'desc')
    .orderBy('d.id', 'desc')
    .limit(d.size + 1)
    .execute()
  const causes = await problems(tx, ctx)
    .select(stamp('p', 'updated_at'))
    .where('p.service_id', '=', service_id)
    .$if(pending, (q) => q.where('p.closed_at', 'is', null))
    .$if(!!cp, (q) => q.where(sql<boolean>`(p.updated_at,p.id)<(${cp?.time}::timestamptz,${cp?.id}::uuid)`))
    .orderBy('p.updated_at', 'desc')
    .orderBy('p.id', 'desc')
    .limit(p.size + 1)
    .execute()
  const key = ({ id, stamp }: { id: string; stamp: string }) => ({ id, time: stamp })
  const groupPage = g.finish(openGroups, key),
    activePage = d.finish(active, key),
    causesPage = p.finish(causes, key)
  return {
    service_id,
    can_respond: service.can_respond,
    groups: { ...groupPage, data: groupPage.data.map(groupSummary) },
    incidents: { ...activePage, data: activePage.data.map(summary) },
    problems: { ...causesPage, data: causesPage.data.map(problemSummary) },
  }
}
