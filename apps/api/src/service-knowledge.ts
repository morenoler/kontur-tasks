import type {
  ArticleFeedback,
  ArticleOpen,
  ArticleQuery,
  NewArticle,
  EditArticle,
  RequestRating,
  ServiceReportQuery,
} from '../../../packages/contracts/src/service-knowledge.js'
import { requireServiceAdmin } from '../../../packages/domain/src/service-access.js'
import { customerRatingAccess, rateRequest } from '../../../packages/domain/src/service-knowledge.js'
import {
  articleAccess,
  attachArticle,
  createArticle,
  listArticles,
  manageArticle,
  openArticle,
  rateArticle,
  shareAccess,
  suggestArticles,
  updateArticle,
} from '../../../packages/domain/src/service-articles.js'
import { serviceReport } from '../../../packages/domain/src/service-reports.js'
import { replyAsAgent } from '../../../packages/domain/src/service-replies.js'
import type { Routes, TenantContext } from './http.js'

const reader = ({ tx, actor, params, body }: TenantContext) =>
  articleAccess(tx, actor, params.slug!, params.id!, (body as ArticleOpen).request_id)
const articleId = (body: unknown) => (body as { article_id: string }).article_id
export function registerKnowledge(routes: Routes) {
  routes.tenant('service.articles', ({ tx, actor, secret, params, query }) =>
    listArticles(
      tx,
      actor,
      secret,
      params.id!,
      query as { limit?: number; cursor?: string; portal_id?: string },
    ),
  )
  routes.tenant(
    'service.articleCreate',
    ({ tx, actor, params, body }) => createArticle(tx, actor, params.id!, body as NewArticle),
    ({ tx, actor, params }) => requireServiceAdmin(tx, actor, params.id!),
  )
  routes.tenant(
    'service.articleUpdate',
    ({ tx, actor, params, body, version }) =>
      updateArticle(tx, actor, params.id!, body as EditArticle, version),
    ({ tx, actor, params }) => manageArticle(tx, actor, params.id!),
  )
  routes.tenant(
    'service.articleAttach',
    ({ tx, actor, params, body }) => attachArticle(tx, actor, params.id!, articleId(body), replyAsAgent),
    ({ tx, actor, params, body }) => shareAccess(tx, actor, params.id!, articleId(body)),
  )
  routes.tenant('service.articleSuggestions', ({ tx, actor, params, query }) =>
    suggestArticles(tx, actor, params.slug!, query as ArticleQuery),
  )
  routes.tenant(
    'service.articleOpen',
    ({ tx, actor, params, body }) => openArticle(tx, actor, params.slug!, params.id!, body as ArticleOpen),
    reader,
  )
  routes.tenant(
    'service.articleRating',
    ({ tx, actor, params, body }) =>
      rateArticle(tx, actor, params.slug!, params.id!, body as ArticleFeedback),
    reader,
  )
  routes.tenant(
    'service.requestRating',
    ({ tx, actor, params, body }) => rateRequest(tx, actor, params.slug!, params.id!, body as RequestRating),
    ({ tx, actor, params }) => customerRatingAccess(tx, actor, params.slug!, params.id!),
  )
  routes.tenant('service.report', ({ tx, actor, params, query }) =>
    serviceReport(tx, actor, params.id!, query as ServiceReportQuery),
  )
}
