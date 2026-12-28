import { createHash } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { DevObject, DeliveryMetrics, DeliveryQuery } from '../../contracts/src/development.js'
import type { ReleaseWarning } from '../../contracts/src/releases.js'
import type { Context } from './context.js'
import type { IntegrationQuery } from './integrations.js'
import { invalid } from './errors.js'
import { paging } from './members.js'
import { issueVisible, requireIssue, requireProject } from './permissions.js'

// Project membership is checked by the reader. A second gate checks the
// repository grant, its owner's membership and the connection's current scope.
function readable(ctx: Context, project: string) {
  return sql<boolean>`c.tenant_id=${ctx.tenant_id}::uuid AND c.state='ACTIVE' AND c.provider IN ('GITHUB','GITLAB')
 AND 'read'=ANY(c.scopes) AND ${project}::uuid=ANY(c.project_scope)
 AND (c.owner_id=${ctx.user_id}::uuid OR ${ctx.user_id}::uuid=ANY(c.reader_ids))
 AND EXISTS (SELECT 1 FROM public.memberships m JOIN public.project_access p ON p.tenant_id=m.tenant_id AND p.user_id=m.user_id
   WHERE p.project_id=${project}::uuid AND m.tenant_id=c.tenant_id AND m.user_id=c.owner_id
   AND m.state='ACTIVE' AND m.role IN ('owner','admin'))`
}

// Walk only exact repository-local object identities. A distinct recursive
// union makes repeated edges and multiple ways to a commit count once.
function graph(ctx: Context, project: string, issues?: string[]) {
  return sql`WITH RECURSIVE objects AS (
  SELECT d.* FROM public.dev_objects d JOIN public.connections c ON c.tenant_id=d.tenant_id AND c.id=d.connection_id
  WHERE d.project_id=${project}::uuid AND ${readable(ctx, project)}
 ), related(issue_id,object_id) AS (
  SELECT l.issue_id,l.dev_object_id FROM public.dev_issue_links l
  JOIN objects d ON d.id=l.dev_object_id AND d.tenant_id=l.tenant_id
  JOIN public.issues i ON i.id=l.issue_id AND i.tenant_id=l.tenant_id
  WHERE i.project_id=${project}::uuid AND ${issueVisible(ctx, 'i', false)}
  ${issues ? sql`AND i.id=ANY(${issues}::uuid[])` : sql``}
  UNION
  SELECT r.issue_id,e.from_id FROM related r
  JOIN public.dev_object_edges e ON e.to_id=r.object_id
  JOIN objects d ON d.id=e.from_id AND d.tenant_id=e.tenant_id
 )`
}

export async function listDevelopment(
  tx: Tx,
  ctx: Context,
  secret: string,
  issueId: string,
  query: IntegrationQuery,
) {
  const issue = await requireIssue(tx, ctx, issueId)
  const page = paging(ctx, secret, 'dev-objects:' + issueId, query),
    cursor = page.position<{ at: string; id: string }>()
  const rows = await sql<DevObject>`${graph(ctx, issue.project_id, [issueId])}
 SELECT d.id,d.connection_id,d.kind,d.external_id,d.revision::float8 AS revision,d.state,d.url,
  coalesce(d.metadata->>'title',d.metadata->>'branch',d.metadata->>'name',left(d.metadata->>'message',1024)) AS title,
  d.service,d.environment,to_char(d.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
  to_char(d.completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS completed_at,
  (d.metadata->>'approved')::boolean AS approved
 FROM objects d JOIN related r ON r.object_id=d.id
 ${cursor ? sql`WHERE (d.occurred_at,d.id)<(${cursor.at}::timestamptz,${cursor.id}::uuid)` : sql``}
 ORDER BY d.occurred_at DESC,d.id DESC LIMIT ${page.size + 1}`.execute(tx)
  return page.finish(rows.rows, (row) => ({ at: row.occurred_at, id: row.id }))
}

type WarningCandidate = {
  issue_id: string
  id: string
  kind: string
  state: string
  revision: string
  review_required: boolean | null
  approved: boolean | null
}
export async function developmentReadiness(tx: Tx, ctx: Context, project: string, issues: string[]) {
  const connections = await sql<{ incomplete: boolean; at: Date | null }>`SELECT
 bool_or(c.last_sync_at IS NULL OR c.last_sync_at<clock_timestamp()-make_interval(mins=>c.max_age_minutes)) AS incomplete,
 min(c.last_sync_at) AS at FROM public.connections c WHERE ${readable(ctx, project)} HAVING count(*)>0`.execute(
    tx,
  )
  const status = connections.rows[0]
  if (!status) return
  const warnings: ReleaseWarning[] = []
  if (issues.length) {
    const result = await sql<WarningCandidate>`${graph(ctx, project, issues)}, checks AS (
   SELECT r.issue_id,d.id,d.kind,d.state,d.revision,(d.metadata->>'review_required')::boolean AS review_required,
   (d.metadata->>'approved')::boolean AS approved,
   row_number() OVER(PARTITION BY r.issue_id,d.connection_id,d.kind,d.service,d.metadata->>'pipeline'
    ORDER BY coalesce(d.completed_at,d.occurred_at) DESC,d.occurred_at DESC,d.id DESC) AS position
   FROM related r JOIN objects d ON d.id=r.object_id WHERE d.kind IN ('PULL_REQUEST','BUILD')
  )
  SELECT * FROM checks WHERE kind='PULL_REQUEST' OR position=1 ORDER BY issue_id,id`.execute(tx)
    for (const row of result.rows) {
      const add = (kind: ReleaseWarning['kind']) => {
        const key = createHash('sha256')
          .update(row.issue_id + ':' + row.id + ':' + row.revision)
          .digest('hex')
        warnings.push({
          id: kind + '/' + key,
          kind,
          issue_id: row.issue_id,
          parent_id: null,
          object_id: row.id,
        })
      }
      if (row.kind === 'BUILD') {
        if (['FAILED', 'FAILURE', 'CANCELLED', 'CANCELED', 'ERROR'].includes(row.state)) add('FAILED_BUILD')
      } else {
        if (['OPEN', 'OPENED', 'DRAFT'].includes(row.state)) add('OPEN_PR')
        if (row.review_required && !row.approved && !['CLOSED', 'DECLINED'].includes(row.state))
          add('REVIEW_REQUIRED')
      }
    }
  }
  return {
    warnings,
    summary: { incomplete: status.incomplete, last_sync_at: status.at?.toISOString() ?? null },
  }
}

export async function visibleDevelopmentObjects(tx: Tx, ctx: Context, project: string, ids: string[]) {
  if (!ids.length) return new Set<string>()
  const rows = await sql<{ id: string }>`SELECT d.id FROM public.dev_objects d
 JOIN public.connections c ON c.id=d.connection_id AND c.tenant_id=d.tenant_id
 WHERE d.project_id=${project}::uuid AND d.id=ANY(${ids}::uuid[]) AND ${readable(ctx, project)}`.execute(tx)
  return new Set(rows.rows.map((row) => row.id))
}

export async function measureDelivery(
  tx: Tx,
  ctx: Context,
  project: string,
  input: DeliveryQuery,
): Promise<DeliveryMetrics> {
  await requireProject(tx, ctx, project)
  const first = Temporal.PlainDate.from(input.from),
    end = Temporal.PlainDate.from(input.to)
  const days = first.until(end).days
  if (days < 1) invalid('to', 'INVALID_RANGE')
  const after = first.toZonedDateTime(ctx.timezone).toInstant().toString()
  const before = end.toZonedDateTime(ctx.timezone).toInstant().toString()
  // Compute the first successful delivery over all history BEFORE restricting
  // the reporting window. A redeploy cannot reset lead time or add a new task.
  const { rows } = await sql<{
    deployments: number
    median_seconds: number | null
    delivered: number
    omitted: number
  }>`${graph(ctx, project)},
 deployments AS (
   SELECT id,completed_at FROM objects WHERE kind='DEPLOYMENT' AND state='SUCCESS'
    AND service=${input.service} AND environment=${input.environment}
 ), ancestry(deployment_id,ancestor_id) AS (
   SELECT id,id FROM deployments
   UNION
   SELECT a.deployment_id,e.to_id FROM ancestry a
    JOIN public.dev_object_edges e ON e.from_id=a.ancestor_id
    JOIN objects o ON o.id=e.to_id AND o.tenant_id=e.tenant_id
 ), commits AS (
   SELECT DISTINCT ON (r.issue_id) r.issue_id,o.id,o.occurred_at
    FROM related r JOIN objects o ON o.id=r.object_id
    WHERE o.kind='COMMIT' AND (o.service IS NULL OR o.service=${input.service})
    ORDER BY r.issue_id,o.occurred_at,o.id
 ), firsts AS (
   SELECT c.issue_id,c.occurred_at,min(d.completed_at) AS delivered
   FROM commits c LEFT JOIN ancestry a ON a.ancestor_id=c.id LEFT JOIN deployments d ON d.id=a.deployment_id
   GROUP BY c.issue_id,c.occurred_at
 ), bounds AS (SELECT ${after}::timestamptz AS lo,${before}::timestamptz AS hi),
 published AS (SELECT d.* FROM deployments d,bounds WHERE d.completed_at>=lo AND d.completed_at<hi),
 durations AS (
   SELECT f.issue_id,extract(epoch from f.delivered-f.occurred_at)::float8 AS seconds
   FROM firsts f,bounds WHERE f.delivered>=lo AND f.delivered<hi
 ), missing AS (
   SELECT issue_id FROM durations WHERE seconds<0
   UNION
   SELECT issue_id FROM firsts,bounds WHERE delivered IS NULL AND occurred_at>=lo AND occurred_at<hi
   UNION
   SELECT r.issue_id FROM published p JOIN related r ON r.object_id=p.id
    WHERE NOT EXISTS(SELECT 1 FROM commits c WHERE c.issue_id=r.issue_id)
 )
 SELECT (SELECT count(*)::int FROM published) AS deployments,
  (SELECT count(*)::int FROM missing) AS omitted,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) AS median_seconds,count(*)::int AS delivered
 FROM durations WHERE seconds>=0`.execute(tx)
  const result = rows[0]!
  return { ...result, frequency_per_week: (result.deployments * 7) / days }
}
