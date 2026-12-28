import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { ArticleRow } from '../../db/src/service-knowledge-schema.js'
import type {
  NewArticle,
  EditArticle,
  KnowledgeArticle,
  ArticleQuery,
  ArticleSuggestion,
  ArticleOpen,
  ArticleReading,
  ArticleFeedback,
} from '../../contracts/src/service-knowledge.js'
import { activeContext, type Context } from './context.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { lockAccess, invalidateAccess } from './access.js'
import { invalid, checkVersion, Problem } from './errors.js'
import { paging } from './members.js'
import {
  agentRequest,
  requireServiceAgent,
  requireServiceAdmin,
  requirePortal,
  requirePortalRequest,
} from './service-access.js'

function present(row: ArticleRow): KnowledgeArticle {
  const {
    id,
    version,
    project_id,
    portal_id,
    title,
    body,
    language,
    audience,
    organization_ids,
    state,
    published_revision_id,
    updated_at,
  } = row
  return {
    id,
    version: Number(version),
    project_id,
    portal_id,
    title,
    body,
    language,
    audience,
    organization_ids,
    state,
    published_revision_id,
    updated_at: updated_at.toISOString(),
  }
}
export async function listArticles(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string,
  input: { limit?: number; cursor?: string; portal_id?: string },
) {
  await requireServiceAgent(tx, ctx, project)
  const page = paging(ctx, secret, 'service/articles/' + project, input),
    after = page.position<string>()
  let q = tx.selectFrom('knowledge_articles').selectAll().where('project_id', '=', project)
  if (input.portal_id) q = q.where('portal_id', '=', input.portal_id)
  if (after) q = q.where('id', '>', after)
  const rows = await q
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}
export async function manageArticle(tx: Tx, ctx: Context, id: string, lock = false) {
  const q = tx.selectFrom('knowledge_articles').selectAll().where('id', '=', id)
  const row = await (lock ? q.forUpdate() : q).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireServiceAdmin(tx, ctx, row.project_id)
  return row
}
async function audience(tx: Tx, brand: string, input: Pick<NewArticle, 'audience' | 'organization_ids'>) {
  if ((input.audience === 'BRAND') !== !input.organization_ids.length)
    invalid('organization_ids', 'INVALID_AUDIENCE')
  if (!input.organization_ids.length) return
  const allowed = await tx
    .selectFrom('customer_orgs')
    .select('id')
    .where('brand_id', '=', brand)
    .where('id', 'in', input.organization_ids)
    .where('active', '=', true)
    .execute()
  if (allowed.length !== input.organization_ids.length) invalid('organization_ids', 'UNAVAILABLE')
}

async function finishArticle(tx: Tx, ctx: Context, article: ArticleRow) {
  const { tenant_id, brand_id, id, title, body, language, audience, organization_ids, version, state } =
    article
  let row = article
  if (state === 'PUBLISHED') {
    const revision = await tx
      .insertInto('article_revisions')
      .values({
        tenant_id,
        brand_id,
        article_id: id,
        article_version: version,
        title,
        body,
        language,
        audience,
        organization_ids,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    row = await tx
      .updateTable('knowledge_articles')
      .set({ published_revision_id: revision.id })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow()
  }
  const action = 'article.' + state.toLowerCase()
  await audit(tx, ctx, {
    target_type: 'knowledge_article',
    target_id: id,
    action,
    changes: { version: Number(version), audience },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'knowledge_article',
    aggregate_id: id,
    aggregate_version: version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
  return present(row)
}

export async function createArticle(tx: Tx, ctx: Context, project_id: string, input: NewArticle) {
  await requireServiceAdmin(tx, ctx, project_id)
  const portal = await tx
    .selectFrom('portals as p')
    .innerJoin('service_brands as b', 'b.id', 'p.brand_id')
    .where('p.id', '=', input.portal_id)
    .where('b.project_id', '=', project_id)
    .where('p.enabled', '=', true)
    .select('p.brand_id')
    .executeTakeFirst()
  if (!portal) throw new Problem('NOT_FOUND')
  await audience(tx, portal.brand_id, input)
  const row = await tx
    .insertInto('knowledge_articles')
    .values({
      ...input,
      tenant_id: ctx.tenant_id,
      brand_id: portal.brand_id,
      project_id,
      published_revision_id: null,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  return finishArticle(tx, ctx, row)
}
export async function updateArticle(tx: Tx, ctx: Context, id: string, input: EditArticle, version?: number) {
  const state = input.state ?? 'DRAFT'
  if (state !== 'DRAFT') await lockAccess(tx, ctx)
  const previous = await manageArticle(tx, ctx, id, true)
  checkVersion(previous.version, version)
  if (state !== 'ARCHIVED') await audience(tx, previous.brand_id, { ...previous, ...input })
  const row = await tx
    .updateTable('knowledge_articles')
    .where('id', '=', id)
    .set({
      ...input,
      state,
      version: sql<string>`version+1`,
      updated_at: new Date(),
      published_revision_id: state === 'ARCHIVED' ? null : previous.published_revision_id,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  if (previous.published_revision_id && state !== 'DRAFT') await invalidateAccess(tx, ctx)
  return finishArticle(tx, ctx, row)
}

// Only the immutable public revision is searchable. Even a currently edited
// draft's title and audience must not change what a customer can discover.
function published(tx: Tx, ctx: Context, portal: { id: string; brand_id: string }) {
  return tx
    .selectFrom('knowledge_articles as a')
    .innerJoin('article_revisions as r', 'r.id', 'a.published_revision_id')
    .where('a.portal_id', '=', portal.id)
    .where('a.brand_id', '=', portal.brand_id)
    .where(
      sql<boolean>`(r.audience='BRAND' or exists(select from public.customer_org_members cm
      join public.customer_orgs o on o.id=cm.org_id and o.active where cm.brand_id=r.brand_id
      and cm.user_id=${ctx.user_id}::uuid and cm.org_id=any(r.organization_ids)))`,
    )
    .select([
      'a.id',
      'r.id as revision_id',
      'r.title',
      'r.language',
      sql<string>`left(r.body,220)`.as('excerpt'),
      sql<
        boolean | null
      >`(select vote.helpful from public.article_ratings vote where vote.revision_id=r.id and vote.user_id=${ctx.user_id}::uuid)`.as(
        'current_rating',
      ),
    ])
}
export async function suggestArticles(
  tx: Tx,
  ctx: Context,
  slug: string,
  input: ArticleQuery,
): Promise<{ data: ArticleSuggestion[] }> {
  const portal = await requirePortal(tx, ctx, slug)
  const q = rankedArticles(tx, ctx, portal, input)
  return { data: await q.execute() }
}
function rankedArticles(
  tx: Tx,
  ctx: Context,
  portal: { id: string; brand_id: string; locale: 'ru' | 'en' },
  input: ArticleQuery,
  scenario?: string,
) {
  const locale = input.language ?? (ctx.locale === 'ru' || ctx.locale === 'en' ? ctx.locale : portal.locale)
  let q = published(tx, ctx, portal).where('r.language', '=', locale)
  if (input.q) {
    const words = [...new Set(input.q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, 20)
    if (!words.length) return q.where(sql<boolean>`false`)
    const lang = locale === 'ru' ? sql`'russian'::regconfig` : sql`'english'::regconfig`
    const query = sql`to_tsquery(${lang},${words.join(' | ')})`
    // PostgreSQL instances initialized with C locale do not fold uppercase Cyrillic letters.
    const doc = sql`(setweight(to_tsvector(${lang},lower(r.title COLLATE pg_catalog."pg_c_utf8")),'A') ||
      setweight(to_tsvector(${lang},lower(r.body COLLATE pg_catalog."pg_c_utf8")),'B'))`
    q = q.where(sql<boolean>`${doc} @@ ${query}`)
    // A brand may provide topic hints for its services. Rank only within
    // actual question matches. Private configuration never reaches the model.
    const terms = scenario
      ?.toLowerCase()
      .match(/[\p{L}\p{N}]{2,64}/gu)
      ?.slice(0, 30)
    if (terms?.length) {
      const topic = sql`to_tsquery(${lang},${terms.join(' | ')})`
      q = q.orderBy(sql<number>`ts_rank_cd(${doc},${topic})`, 'desc')
    }
    q = q.orderBy(sql<number>`ts_rank_cd(${doc},${query})`, 'desc')
  }
  return q.orderBy('r.created_at', 'desc').orderBy('a.id').limit(5)
}
// Customer credentials do not include the internal ai.restricted grant.
// Restrict before ranking so private articles cannot displace eligible ones.
export async function dialogueSources(
  tx: Tx,
  ctx: Context,
  portal: { id: string; brand_id: string; locale: 'ru' | 'en' },
  project: string,
  question: string,
  service: string,
) {
  const { assistant } = await tx
    .selectFrom('service_brands')
    .where('id', '=', portal.brand_id)
    .select('assistant')
    .executeTakeFirstOrThrow()
  return rankedArticles(
    tx,
    ctx,
    portal,
    { q: Array.from(question).slice(0, 255).join('') },
    service + ' ' + assistant,
  )
    .where('r.audience', '=', 'BRAND')
    .where('a.project_id', '=', project)
    .select('r.body')
    .forShare('a')
    .execute()
}
export async function articleAccess(tx: Tx, ctx: Context, slug: string, id: string, requestId?: string) {
  const portal = await requirePortal(tx, ctx, slug)
  const row = await published(tx, ctx, portal)
    .where('a.id', '=', id)
    .select('r.body')
    .forShare('a')
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (requestId) {
    await requirePortalRequest(tx, ctx, slug, requestId)
    const linked = await tx
      .selectFrom('article_shares')
      .select('id')
      .where('article_id', '=', id)
      .where('request_id', '=', requestId)
      .executeTakeFirst()
    if (!linked) throw new Problem('NOT_FOUND')
  }
  return { portal, row }
}
export async function openArticle(
  tx: Tx,
  ctx: Context,
  slug: string,
  id: string,
  input: ArticleOpen,
): Promise<ArticleReading> {
  const { portal, row } = await articleAccess(tx, ctx, slug, id, input.request_id)
  await tx
    .insertInto('article_opens')
    .values({
      tenant_id: ctx.tenant_id,
      brand_id: portal.brand_id,
      user_id: ctx.user_id,
      revision_id: row.revision_id,
      request_id: input.request_id ?? null,
    })
    .execute()
  return row
}
export async function rateArticle(tx: Tx, ctx: Context, slug: string, id: string, input: ArticleFeedback) {
  const { portal, row } = await articleAccess(tx, ctx, slug, id, input.request_id)
  if (row.revision_id !== input.revision_id) throw new Problem('CONFLICT')
  const result = await tx
    .insertInto('article_ratings')
    .values({
      tenant_id: ctx.tenant_id,
      brand_id: portal.brand_id,
      user_id: ctx.user_id,
      revision_id: row.revision_id,
      request_id: input.request_id ?? null,
      helpful: input.helpful,
    })
    .onConflict((c) => c.columns(['tenant_id', 'revision_id', 'user_id']).doNothing())
    .returning(['revision_id', 'helpful'])
    .executeTakeFirst()
  if (!result) throw new Problem('CONFLICT')
  return result
}

export async function shareAccess(tx: Tx, ctx: Context, request_id: string, article_id: string) {
  const request = await agentRequest(tx, ctx, request_id)
  const recipient = await activeContext(tx, {
    tenant_id: ctx.tenant_id,
    user_id: request.requester_id,
    trace_id: ctx.trace_id,
  })
  const portal = await tx
    .selectFrom('portals')
    .select('slug')
    .where('id', '=', request.portal_id)
    .executeTakeFirstOrThrow()
  await requirePortalRequest(tx, recipient, portal.slug, request.id)
  await articleAccess(tx, recipient, portal.slug, article_id)
  return { request, slug: portal.slug }
}
export type SendArticle = (
  tx: Tx,
  ctx: Context,
  id: string,
  input: { body: string; visibility: 'SHARED'; attachment_ids: string[] },
) => Promise<string>
export async function attachArticle(
  tx: Tx,
  ctx: Context,
  request_id: string,
  article_id: string,
  reply: SendArticle,
) {
  const { request, slug } = await shareAccess(tx, ctx, request_id, article_id)
  const tenant = await tx
    .selectFrom('tenants')
    .where('id', '=', ctx.tenant_id)
    .select('slug')
    .executeTakeFirstOrThrow()
  // Other request participants may lack article access. Publish the link
  // only and recheck the reader's audience when the portal opens it.
  const body =
    '/t/' + tenant.slug + '/portal/' + slug + '/articles/' + article_id + '?request_id=' + request_id
  const comment_id = await reply(tx, ctx, request_id, { body, visibility: 'SHARED', attachment_ids: [] })
  await tx
    .insertInto('article_shares')
    .values({
      tenant_id: ctx.tenant_id,
      brand_id: request.brand_id,
      request_id,
      article_id,
      issue_id: request.issue_id,
      comment_id,
    })
    .execute()
  return { article_id }
}
