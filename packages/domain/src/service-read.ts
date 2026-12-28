import { visibleFile } from './service-uploads.js'
import type { Tx } from '../../db/src/index.js'
import type { RequestRow } from '../../db/src/service-schema.js'
import type { Context } from './context.js'
import type {
  PortalQuery,
  PortalFile,
  PortalForm,
  PortalRequest,
  ServiceRequest,
} from '../../contracts/src/service.js'
import { agentRequest, requirePortal, requirePortalRequest, visibleRequests } from './service-access.js'
import { sql } from 'kysely'
import { paging } from './members.js'
import { exposedForm } from './service-catalog.js'
import { requireIssue } from './permissions.js'
import { portalRating } from './service-knowledge.js'
import { hasFeature } from './features.js'
import { Problem } from './errors.js'

function projection(row: RequestRow, key: string) {
  return {
    id: row.id,
    version: Number(row.version),
    key,
    summary: row.public_summary,
    service: row.service_title,
    status: row.public_status,
    closed: row.closed,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }
}
export async function customerRequests(
  tx: Tx,
  ctx: Context,
  secret: string,
  slug: string,
  input: PortalQuery,
) {
  const portal = await requirePortal(tx, ctx, slug)
  const page = paging(ctx, secret, 'portal:' + portal.id, input)
  const cursor = page.position<{ id: string; time: string }>()
  const term = input.q?.toLowerCase()
  const items = await visibleRequests(tx, ctx, portal)
    .selectAll('sr')
    .select([
      'i.key',
      sql<string>`to_char(sr.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as('time'),
    ])
    .$if(input.closed !== undefined, (q) => q.where('sr.closed', '=', input.closed === 'true'))
    .$if(!!term, (q) =>
      q.where(sql<boolean>`(strpos(lower(i.key),${term})>0 OR strpos(lower(sr.public_summary COLLATE pg_catalog."pg_c_utf8"),${term})>0 OR
 EXISTS(SELECT FROM public.comments c WHERE c.issue_id=sr.issue_id AND c.tenant_id=sr.tenant_id AND c.visibility='SHARED' AND c.deleted_at IS NULL
 AND strpos(lower(c.body COLLATE pg_catalog."pg_c_utf8"),${term})>0
 AND (c.parent_id IS NULL OR EXISTS (SELECT FROM public.comments root WHERE root.id=c.parent_id AND root.visibility='SHARED'))))`),
    )
    .$if(!!cursor, (q) =>
      q.where(sql<boolean>`(sr.updated_at,sr.id)<(${cursor?.time}::timestamptz,${cursor?.id}::uuid)`),
    )
    .orderBy('sr.updated_at', 'desc')
    .orderBy('sr.id', 'desc')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(items, (r) => ({ id: r.id, time: r.time }))
  return { ...result, data: result.data.map((r) => projection(r, r.key)) }
}

export async function myOrganizations(tx: Tx, ctx: Context, brand_id: string) {
  return tx
    .selectFrom('customer_org_members as m')
    .innerJoin('customer_orgs as o', 'o.id', 'm.org_id')
    .select(['o.name', 'o.id'])
    .where('m.user_id', '=', ctx.user_id)
    .where('o.active', '=', true)
    .where('m.brand_id', '=', brand_id)
    .orderBy('o.name')
    .execute()
}
export async function reviewForms(tx: Tx, ctx: Context, row: RequestRow, team: boolean) {
  const enabled = await hasFeature(tx, ctx, 'FORMS')
  const extras = await tx
    .selectFrom('request_forms as x')
    .innerJoin('form_revisions as r', 'r.id', 'x.form_revision_id')
    .innerJoin('forms as f', 'f.id', 'r.form_id')
    .select([
      'x.id',
      'x.version',
      'x.answers',
      'x.visibility',
      'r.schema',
      'x.form_revision_id',
      'f.current_revision_id',
    ])
    .where('x.request_id', '=', row.id)
    .$if(!team, (q) => q.where('x.visibility', '=', 'SHARED'))
    .orderBy('x.created_at')
    .orderBy('x.id')
    .execute()
  return extras.map((x) => ({
    id: x.id,
    version: Number(x.version),
    answers: x.answers,
    visibility: x.visibility,
    form: exposedForm(x.schema, x.form_revision_id),
    can_answer:
      enabled &&
      x.answers === null &&
      x.form_revision_id === x.current_revision_id &&
      (team ? x.visibility === 'INTERNAL' : ctx.user_id === row.requester_id),
  }))
}
async function requestBase(tx: Tx, r: RequestRow) {
  const issue = await tx
    .selectFrom('issues')
    .select('key')
    .where('id', '=', r.issue_id)
    .executeTakeFirstOrThrow()
  const revision = await tx
    .selectFrom('form_revisions')
    .select('schema')
    .where('id', '=', r.form_revision_id)
    .executeTakeFirstOrThrow()
  return { key: issue.key, form: exposedForm(revision.schema, r.form_revision_id), answers: r.answers }
}

export async function getPortalRequest(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
): Promise<PortalRequest> {
  const { request: r, portal } = await requirePortalRequest(tx, ctx, slug, id)
  const base = await requestBase(tx, r)
  const comments = await tx
    .selectFrom('comments as c')
    .innerJoin('users as u', 'u.id', 'c.author_id')
    .leftJoin('article_shares as a', 'a.comment_id', 'c.id')
    .select([
      'c.id',
      'c.body',
      'c.author_id',
      'u.name as author',
      'c.created_at',
      'c.updated_at',
      'a.article_id',
    ])
    .where('c.issue_id', '=', r.issue_id)
    .where('c.visibility', '=', 'SHARED')
    .where('c.deleted_at', 'is', null)
    .where(
      sql<boolean>`(c.parent_id IS NULL OR EXISTS(SELECT FROM public.comments root WHERE root.id=c.parent_id AND root.visibility='SHARED'))`,
    )
    .orderBy('c.created_at')
    .orderBy('c.id')
    .execute()
  const byComment = new Map<string | null, PortalFile[]>()
  if (await hasFeature(tx, ctx, 'FILES')) {
    const files = await tx
      .selectFrom('attachments as f')
      .select(['f.id', 'f.filename', 'f.media_type', 'f.size_bytes', 'f.comment_id'])
      .where('f.issue_id', '=', r.issue_id)
      .where('f.state', '=', 'READY')
      .where('f.kind', '=', 'FILE')
      .where('f.deleted_at', 'is', null)
      .where(visibleFile())
      .orderBy('f.created_at')
      .orderBy('f.id')
      .execute()
    for (const f of files) {
      if (!f.size_bytes || !f.media_type) continue
      const item = { id: f.id, filename: f.filename, size_bytes: f.size_bytes, media_type: f.media_type }
      byComment.set(f.comment_id, [...(byComment.get(f.comment_id) ?? []), item])
    }
  }
  const mine = ctx.user_id === r.requester_id
  const organizations = mine ? await myOrganizations(tx, ctx, r.brand_id) : []
  const forms: PortalForm[] = (await reviewForms(tx, ctx, r, false)).map(
    ({ visibility: _private, ...item }) => item,
  )
  const site = await tx
    .selectFrom('tenants')
    .select('slug')
    .where('id', '=', ctx.tenant_id)
    .executeTakeFirstOrThrow()
  const replies = comments.map((c) => ({
    id: c.id,
    body: c.body,
    author: c.author,
    mine: c.author_id === ctx.user_id,
    created_at: c.created_at.toISOString(),
    updated_at: c.updated_at.toISOString(),
    attachments: byComment.get(c.id) ?? [],
    article_id: c.article_id,
  }))
  return {
    ...projection(r, base.key),
    ...base,
    replies,
    forms,
    ...(await portalRating(tx, ctx, r.id)),
    can_share: mine,
    can_reply: portal.channels.includes('PORTAL'),
    shared_org: organizations.find((o) => o.id === r.shared_org_id) ?? null,
    organizations,
    attachments: byComment.get(null) ?? [],
    url: '/t/' + site.slug + '/portal/' + slug + '/requests/' + id,
  }
}

export async function getAgentRequest(tx: Tx, ctx: Context, id: string): Promise<ServiceRequest> {
  const r = await agentRequest(tx, ctx, id)
  const grant = await requireIssue(tx, ctx, r.issue_id)
  const requester = await tx
    .selectFrom('users')
    .select(['id', 'name'])
    .where('id', '=', r.requester_id)
    .executeTakeFirst()
  if (!requester) throw new Problem('NOT_FOUND')
  const participants = await tx
    .selectFrom('request_participants')
    .select('user_id')
    .where('request_id', '=', id)
    .orderBy('user_id')
    .execute()
  const can_note = grant.permissions.includes('comment.internal')
  const all = await reviewForms(tx, ctx, r, true)
  return {
    id,
    version: Number(r.version) + Number(r.assignment_revision),
    ...(await requestBase(tx, r)),
    requester,
    channel: r.channel,
    project_id: r.project_id,
    issue_id: r.issue_id,
    portal_id: r.portal_id,
    brand_id: r.brand_id,
    status: r.public_status,
    service: r.service_title,
    shared_org_id: r.shared_org_id,
    participant_ids: participants.map((x) => x.user_id),
    forms: all.filter((f) => can_note || f.visibility === 'SHARED'),
    can_reply: grant.permissions.includes('comment.shared'),
    can_note,
  }
}
