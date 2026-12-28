import { z } from 'zod'
import {
  tenant,
  id,
  version,
  dateTime,
  pageQuery,
  pageOf,
  errorCase,
  exampleId as uid,
  type Operation,
} from './base.js'

const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !v.includes('\0'))
const language = z.enum(['ru', 'en'])
const articleFields = z.strictObject({
  title: text(255),
  body: text(50000),
  language,
  audience: z.enum(['BRAND', 'ORGANIZATIONS']),
  organization_ids: z
    .array(id)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length),
  state: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']),
})
export const newArticle = articleFields.extend({ portal_id: id })
export const editArticle = articleFields.partial().refine((value) => Object.keys(value).length > 0)
const article = newArticle.extend({
  id,
  version,
  project_id: id,
  published_revision_id: id.nullable(),
  updated_at: dateTime,
})
const suggestion = z.strictObject({
  id,
  revision_id: id,
  title: z.string(),
  excerpt: z.string(),
  language,
  current_rating: z.boolean().nullable(),
})
const reading = suggestion.extend({ body: z.string() })
const lookup = z.strictObject({ q: text(255, 0).optional(), language: language.optional() })
const openInput = z.strictObject({ request_id: id.optional() })
const helpfulInput = openInput.extend({ revision_id: id, helpful: z.boolean() })
const helpfulResult = z.strictObject({ revision_id: id, helpful: z.boolean() })
const attach = z.strictObject({ article_id: id })
const score = z.int().min(1).max(5)
const requestRating = z.strictObject({ score, comment: text(2000, 0).optional() })
const customerResult = requestRating.required()
const count = z.int().nonnegative()
const fraction = z.number().min(0).max(1).nullable()
const sla = z.strictObject({ completed: count, timely: count, ratio: fraction })
const metrics = z.strictObject({
  open: count,
  responses: count,
  average_rating: z.number().min(1).max(5).nullable(),
  article_opens: count,
  article_ratings: count,
  article_positive_ratio: fraction,
  sla: z.strictObject({ FIRST_RESPONSE: sla, RESOLUTION: sla }),
})
const dimension = z.enum(['QUEUE', 'AGENT', 'DATE'])
const date = z.iso.date().refine((v) => !v.startsWith('0000-'))
const reportQuery = z.strictObject({
  from: date,
  to: date,
  group_by: dimension.optional(),
  queue_id: id.optional(),
  agent_id: id.optional(),
})
const report = z.strictObject({
  from: date,
  to: date,
  timezone: z.string(),
  group_by: dimension,
  total: metrics,
  groups: z.array(z.strictObject({ id: z.string().nullable(), label: z.string(), metrics })),
})

export type NewArticle = z.infer<typeof newArticle>
export type EditArticle = z.infer<typeof editArticle>
export type KnowledgeArticle = z.infer<typeof article>
export type ArticleSuggestion = z.infer<typeof suggestion>
export type ArticleReading = z.infer<typeof reading>
export type ArticleQuery = z.infer<typeof lookup>
export type ArticleOpen = z.infer<typeof openInput>
export type ArticleFeedback = z.infer<typeof helpfulInput>
export type RequestRating = z.infer<typeof requestRating>
export type ServiceReportQuery = z.infer<typeof reportQuery>
export type ServiceMetrics = z.infer<typeof metrics>
export type ServiceReport = z.infer<typeof report>

const scope = 'project',
  project = tenant + '/service/projects/{id}',
  portal = tenant + '/portal/{slug}',
  articles = portal + '/articles',
  entry = articles + '/{id}'
const denied = errorCase(403, 'FORBIDDEN'),
  stale = errorCase(412, 'STALE_VERSION'),
  missing = errorCase(404, 'NOT_FOUND')
const sample: NewArticle = {
  portal_id: uid,
  title: 'Вход в приложение',
  body: 'Откройте настройки профиля.',
  language: 'ru',
  audience: 'BRAND',
  organization_ids: [],
  state: 'DRAFT',
}
const card: KnowledgeArticle = {
  ...sample,
  id: uid,
  version: 1,
  project_id: uid,
  published_revision_id: null,
  updated_at: '2027-01-15T11:00:00Z',
}
const hint: ArticleSuggestion = {
  id: uid,
  revision_id: uid,
  title: sample.title,
  language: 'ru',
  excerpt: sample.body,
  current_rating: null,
}
const dates = { from: '2027-01-01', to: '2027-01-31' }
const empty = { completed: 0, timely: 0, ratio: null }
const total: ServiceMetrics = {
  open: 0,
  responses: 0,
  average_rating: null,
  article_opens: 0,
  article_ratings: 0,
  article_positive_ratio: null,
  sla: { FIRST_RESPONSE: empty, RESOLUTION: empty },
}
export const knowledgeOperations: Operation[] = [
  {
    id: 'service.articles',
    scope,
    method: 'GET',
    path: project + '/articles',
    summary: 'Статьи проекта и опубликованные редакции',
    query: pageQuery.extend({ portal_id: id.optional() }),
    response: pageOf(article),
    examples: [{ result: { data: [card], has_more: false, next_cursor: null } }, denied],
  },
  {
    id: 'service.articleCreate',
    scope,
    method: 'POST',
    path: project + '/articles',
    summary: 'Создать статью с ограничением аудитории',
    request: newArticle,
    response: article,
    status: 201,
    examples: [{ body: sample, result: card }, denied],
  },
  {
    id: 'service.articleUpdate',
    scope,
    method: 'PATCH',
    path: tenant + '/service/articles/{id}',
    match: true,
    summary: 'Изменить черновик, опубликовать редакцию или убрать статью из выдачи',
    request: editArticle,
    response: article,
    examples: [
      {
        body: { state: 'PUBLISHED' },
        result: { ...card, state: 'PUBLISHED', version: 2, published_revision_id: uid },
      },
      stale,
    ],
  },
  {
    id: 'service.articleAttach',
    scope,
    method: 'POST',
    path: tenant + '/service/requests/{id}/articles',
    summary: 'Дать заявителю ссылку на доступную ему статью',
    request: attach,
    response: attach,
    examples: [{ body: { article_id: uid }, result: { article_id: uid } }, missing],
  },
  {
    id: 'service.articleSuggestions',
    scope: 'portal',
    method: 'GET',
    path: articles,
    summary: 'До пяти доступных материалов по вопросу клиента',
    query: lookup,
    response: z.strictObject({ data: z.array(suggestion).max(5) }),
    examples: [{ query: { q: 'Вход', language: 'ru' }, result: { data: [hint] } }, { result: { data: [] } }],
  },
  {
    id: 'service.articleOpen',
    scope: 'portal',
    method: 'POST',
    path: entry + '/open',
    summary: 'Открыть доступную редакцию статьи',
    request: openInput,
    response: reading,
    examples: [{ body: {}, result: { ...hint, body: sample.body } }, missing],
  },
  {
    id: 'service.articleRating',
    scope: 'portal',
    method: 'POST',
    path: entry + '/rating',
    summary: 'Один раз оценить полезность прочитанной редакции',
    request: helpfulInput,
    response: helpfulResult,
    examples: [
      { body: { revision_id: uid, helpful: true }, result: { revision_id: uid, helpful: true } },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'service.requestRating',
    scope: 'portal',
    method: 'POST',
    path: portal + '/requests/{id}/rating',
    summary: 'Оставить один отзыв о закрытой заявке',
    request: requestRating,
    response: customerResult,
    examples: [{ body: { score: 5 }, result: { score: 5, comment: '' } }, errorCase(409, 'CONFLICT')],
  },
  {
    id: 'service.report',
    scope,
    method: 'GET',
    path: project + '/reports',
    query: reportQuery,
    summary: 'Отчёт по очередям, агентам или датам с долями успешных циклов SLA',
    response: report,
    examples: [
      { query: dates, result: { ...dates, timezone: 'UTC', group_by: 'QUEUE', total, groups: [] } },
      denied,
    ],
  },
]
