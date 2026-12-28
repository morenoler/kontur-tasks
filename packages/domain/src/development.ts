import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx } from '../../db/src/index.js'
import type { DevInput, DevReceipt } from '../../contracts/src/development.js'
import { requireManager, type Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { changedAt, checkScope } from './integrations.js'
import { lockProject } from './issues.js'
import { canonicalJson } from './pagination.js'
import { issueVisible, requireProject } from './permissions.js'

export function issueKeys(input: DevInput) {
  const payload = input.payload
  const keys = new Set(payload.issue_keys ?? [])
  const titles =
    input.kind === 'BRANCH'
      ? [payload.branch, payload.name]
      : input.kind === 'COMMIT'
        ? [payload.message]
        : input.kind === 'PULL_REQUEST'
          ? [payload.title, payload.branch]
          : []
  for (const text of titles) {
    if (!text) continue
    for (const result of text.matchAll(
      /(?<![\p{L}\p{N}])[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,18}(?![\p{L}\p{N}])/gu,
    ))
      keys.add(result[0])
  }
  return [...keys].sort()
}

export async function authorizeDevelopment(tx: Tx, ctx: Context, id: string, input: DevInput) {
  requireManager(ctx)
  const service = await tx
    .selectFrom('connections')
    .selectAll()
    .where('id', '=', id)
    .where('state', '=', 'ACTIVE')
    .where('owner_id', '=', ctx.user_id)
    .where('provider', 'in', ['GITHUB', 'GITLAB'])
    .executeTakeFirst()
  if (!service) throw new Problem('NOT_FOUND')
  if (!service.scopes.includes('write')) throw new Problem('FORBIDDEN')
  const project =
    input.payload.project_id ?? (service.project_scope.length === 1 ? service.project_scope[0] : undefined)
  if (!project) invalid('payload.project_id', 'REQUIRED')
  checkScope(service, project)
  if ((await requireProject(tx, ctx, project)).archived_at) throw new Problem('CONFLICT')
  return project
}

async function linkIssues(tx: Tx, ctx: Context, project: string, id: string, input: DevInput) {
  await tx.deleteFrom('dev_issue_links').where('dev_object_id', '=', id).execute()
  const keys = issueKeys(input)
  if (!keys.length) return
  // The permanent alias table includes previous keys; reserved numbers have
  // no issue. Authorization and project scope are checked before linking.
  await sql`INSERT INTO public.dev_issue_links(tenant_id,dev_object_id,issue_id)
 SELECT DISTINCT i.tenant_id,${id}::uuid,i.id FROM public.issue_keys k
 JOIN public.issues i ON i.id=k.issue_id AND i.tenant_id=k.tenant_id
 WHERE k.key=ANY(${keys}::text[]) AND i.project_id=${project}::uuid AND ${issueVisible(ctx, 'i', false)}`.execute(
    tx,
  )
}

async function linkObjects(
  tx: Tx,
  ctx: Context,
  connection: string,
  project: string,
  id: string,
  input: DevInput,
) {
  const scope = { tenant_id: ctx.tenant_id, connection_id: connection, project_id: project, from_id: id }
  const commits = input.payload.commit_ids ?? [],
    builds = input.payload.build_ids ?? []
  if (input.kind === 'COMMIT' && commits.length) invalid('payload.commit_ids')
  if (['COMMIT', 'BUILD'].includes(input.kind) && builds.length) invalid('payload.build_ids')
  await tx.deleteFrom('dev_object_edges').where('from_id', '=', id).execute()
  await tx.deleteFrom('dev_references').where('from_id', '=', id).execute()
  const links = [
    ...commits.map((external_id) => ({ ...scope, kind: 'COMMIT' as const, external_id })),
    ...builds.map((external_id) => ({ ...scope, kind: 'BUILD' as const, external_id })),
  ]
  if (links.length) await tx.insertInto('dev_references').values(links).execute()
  // Reconcile both directions. References survive a deployment that arrives
  // before its build, and the same SHA in another repository is irrelevant.
  await sql`INSERT INTO public.dev_object_edges(tenant_id,connection_id,project_id,from_id,to_id,relation)
 SELECT r.tenant_id,r.connection_id,r.project_id,r.from_id,o.id,r.kind
 FROM public.dev_references r JOIN public.dev_objects o ON
   o.tenant_id=r.tenant_id AND o.connection_id=r.connection_id AND o.project_id=r.project_id
   AND o.kind=r.kind AND o.external_id=r.external_id
 WHERE r.tenant_id=${ctx.tenant_id}::uuid AND r.connection_id=${connection}::uuid AND r.project_id=${project}::uuid
   AND (r.from_id=${id}::uuid OR o.id=${id}::uuid)
 ON CONFLICT(tenant_id,from_id,to_id,relation) DO NOTHING`.execute(tx)
}

export async function ingestDevelopment(
  tx: Tx,
  ctx: Context,
  connection_id: string,
  input: DevInput,
): Promise<DevReceipt> {
  const tenant_id = ctx.tenant_id
  const project_id = await authorizeDevelopment(tx, ctx, connection_id, input)
  await lockProject(tx, ctx, project_id)
  const locked = await tx
    .selectFrom('connections')
    .select('id')
    .where('id', '=', connection_id)
    .where('state', '=', 'ACTIVE')
    .forUpdate()
    .executeTakeFirst()
  if (!locked) throw new Problem('NOT_FOUND')
  const digest = createHash('sha256').update(canonicalJson(input)).digest('hex')
  const prior = await tx
    .selectFrom('dev_deliveries')
    .select(['id', 'digest', 'state', 'object_id'])
    .where('connection_id', '=', connection_id)
    .where('delivery_id', '=', input.delivery_id)
    .executeTakeFirst()
  if (prior) {
    if (prior.digest !== digest) throw new Problem('KEY_REUSED')
    return { id: prior.id, state: prior.state, object_id: prior.object_id }
  }
  const { external_id, kind, revision, payload } = input
  const current = await tx
    .selectFrom('dev_objects')
    .select(['id', 'project_id', 'revision'])
    .where('kind', '=', kind)
    .where('connection_id', '=', connection_id)
    .where('external_id', '=', external_id)
    .executeTakeFirst()
  if (current && current.project_id !== project_id) throw new Problem('NOT_FOUND')
  const state = payload.state.toUpperCase()
  if (kind === 'DEPLOYMENT' && (!payload.environment || !payload.service))
    invalid('payload', 'DEPLOYMENT_LOCATION')
  const fields = {
    revision,
    state,
    url: payload.url,
    service: payload.service ?? null,
    environment: payload.environment ?? null,
    occurred_at: new Date(input.occurred_at),
    completed_at: payload.completed_at ? new Date(payload.completed_at) : null,
    metadata: {
      title: payload.title,
      name: payload.name,
      branch: payload.branch,
      message: payload.message,
      approved: payload.approved,
      review_required: payload.review_required,
      pipeline: payload.pipeline,
    },
  }
  const delivery = { tenant_id, connection_id, project_id, delivery_id: input.delivery_id, digest }
  if (current && Number(current.revision) >= revision) {
    return tx
      .insertInto('dev_deliveries')
      .values({ ...delivery, object_id: current.id, state: 'IGNORED' })
      .returning(['id', 'object_id', 'state'])
      .executeTakeFirstOrThrow()
  }
  const object = await (
    current
      ? tx
          .updateTable('dev_objects')
          .set({ ...changedAt, ...fields })
          .where('id', '=', current.id)
          .returning(['id','version'])
      : tx
          .insertInto('dev_objects')
          .values({ tenant_id, project_id, connection_id, kind, external_id, ...fields })
          .returning(['id','version'])
  )
    .executeTakeFirstOrThrow()
  await linkIssues(tx, ctx, project_id, object.id, input)
  await linkObjects(tx, ctx, connection_id, project_id, object.id, input)
  await tx
    .insertInto('external_mappings')
    .values({ tenant_id, connection_id, kind, external_id, local_id: object.id, source_revision: revision })
    .onConflict((c) =>
      c
        .columns(['tenant_id', 'connection_id', 'kind', 'external_id'])
        .doUpdateSet({
          source_revision: revision,
          updated_at: sql<Date>`clock_timestamp()`,
          version: sql<string>`external_mappings.version+1`,
        }),
    )
    .execute()
  const receipt = await tx
    .insertInto('dev_deliveries')
    .values({ ...delivery, object_id: object.id, state: 'APPLIED' })
    .returning(['id', 'object_id', 'state'])
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('connections')
    .set({ last_sync_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', connection_id)
    .execute()
  const related = await sql<{ id: string }>`WITH RECURSIVE linked(id) AS (
  SELECT ${object.id}::uuid UNION SELECT e.to_id FROM public.dev_object_edges e JOIN linked l ON l.id=e.from_id
 ) SELECT DISTINCT i.id FROM linked l JOIN public.dev_issue_links d ON d.dev_object_id=l.id
   JOIN public.issues i ON i.tenant_id=d.tenant_id AND i.id=d.issue_id
   WHERE i.project_id=${project_id}::uuid AND ${issueVisible(ctx, 'i', false)} ORDER BY i.id`.execute(tx)
  const targets = related.rows.length ? related.rows.map((r) => r.id) : [undefined]
  for (const [index, issue_id] of targets.entries()) {
    await emitEvent(tx, {
      tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'dev_object',
      aggregate_id: object.id,
      aggregate_version: object.version,
      event_seq: index + 1,
      event_type: 'delivery.received',
      correlation_id: ctx.trace_id,
      payload: { event_id: receipt.id, project_id, issue_id, data: { kind, state, revision } },
    })
  }
  return receipt
}
