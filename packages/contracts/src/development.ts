import { z } from 'zod'
import {
  id,
  version,
  dateTime,
  pageQuery,
  pageOf,
  tenant,
  exampleId,
  errorCase,
  type Operation,
} from './base.js'

export const devKinds = ['BRANCH', 'COMMIT', 'PULL_REQUEST', 'BUILD', 'DEPLOYMENT', 'FEATURE_FLAG'] as const
const kind = z.enum(devKinds)
const label = z.string().trim().min(1).max(255)
const text = z.string().trim().min(1).max(1024)
const unique = <T>(values: T[]) => new Set(values).size === values.length
const refs = z.array(label).max(1000).refine(unique)
const safeUrl = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((value) => {
    const link = new URL(value)
    return !link.username && !link.password
  })
const state = z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/)
export const devInput = z.strictObject({
  delivery_id: label,
  kind,
  external_id: label,
  revision: version,
  occurred_at: dateTime,
  payload: z.strictObject({
    project_id: id.optional(),
    url: safeUrl,
    state,
    title: text.optional(),
    name: text.optional(),
    branch: text.optional(),
    message: z.string().max(30000).optional(),
    service: label.optional(),
    environment: label.optional(),
    completed_at: dateTime.optional(),
    pipeline: label.optional(),
    approved: z.boolean().optional(),
    review_required: z.boolean().optional(),
    issue_keys: z
      .array(z.string().regex(/^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]{0,18}$/))
      .max(500)
      .refine(unique)
      .optional(),
    commit_ids: refs.optional(),
    build_ids: refs.optional(),
  }),
})
export const devReceipt = z.strictObject({ id, object_id: id, state: z.enum(['APPLIED', 'IGNORED']) })
export const developmentObject = z.strictObject({
  id,
  connection_id: id,
  kind,
  external_id: label,
  revision: version,
  state,
  url: safeUrl,
  title: z.string().nullable(),
  service: label.nullable(),
  environment: label.nullable(),
  occurred_at: dateTime,
  completed_at: dateTime.nullable(),
  approved: z.boolean().nullable(),
})
export const deliveryQuery = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
  service: label,
  environment: label,
})
export const deliveryMetrics = z.strictObject({
  deployments: z.int().nonnegative(),
  frequency_per_week: z.number().nonnegative(),
  median_seconds: z.number().nonnegative().nullable(),
  omitted: z.int().nonnegative(),
  delivered: z.int().nonnegative(),
})
export const noteFields = ['key', 'summary', 'status', 'type', 'resolution'] as const
const templateFields = {
  fields: z.array(z.enum(noteFields)).min(1).max(noteFields.length).refine(unique),
  group_by: z.enum(['TYPE', 'NONE']),
}
const templateInput = z.strictObject({ name: z.string().trim().min(1).max(120), ...templateFields })
const template = z.strictObject({ ...templateInput.shape, id, version })
const format = z.enum(['MARKDOWN', 'HTML'])
export const notesInput = z.strictObject({
  ...templateFields,
  format,
  destination: z
    .strictObject({ connection_id: id, space: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) })
    .optional(),
  confirmed_preview_id: id.optional(),
})
export const releaseNotes = z.strictObject({
  content: z.string(),
  filename: z.string(),
  format,
  preview_id: id.nullable(),
  draft_url: safeUrl.nullable(),
  delivery_id: id.nullable(),
  delivery_state: z.enum(['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNKNOWN']).nullable(),
})
export type DevInput = z.infer<typeof devInput>
export type DevReceipt = z.infer<typeof devReceipt>
export type DevObject = z.infer<typeof developmentObject>
export type DeliveryQuery = z.infer<typeof deliveryQuery>
export type DeliveryMetrics = z.infer<typeof deliveryMetrics>
export type ReleaseTemplateInput = z.infer<typeof templateInput>
export type ReleaseTemplate = z.infer<typeof template>
export type NotesInput = z.infer<typeof notesInput>
export type ReleaseNotes = z.infer<typeof releaseNotes>
const missing = errorCase(404, 'NOT_FOUND'),
  conflict = errorCase(409, 'CONFLICT')
const sample = {
  delivery_id: 'git-228',
  kind: 'COMMIT',
  external_id: 'ec402d',
  revision: 1,
  occurred_at: '2027-03-01T10:00:00Z',
  payload: {
    project_id: exampleId,
    url: 'https://github.com/example/shop/commit/ec402d',
    message: 'SHOP-42 Исправлена проверка оплаты',
    state: 'COMMITTED',
  },
}
const empty = { data: [], next_cursor: null, has_more: false }
const options = { fields: ['key', 'summary'], group_by: 'TYPE' }
const note = { ...options, format: 'MARKDOWN' }
const result = {
  content: '# Версия 2.2',
  filename: 'notes.md',
  format: 'MARKDOWN',
  preview_id: null,
  draft_url: null,
  delivery_id: null,
  delivery_state: null,
}
const templates = tenant + '/projects/{id}/release-templates'
const notes = tenant + '/releases/{id}/notes'
export const developmentOperations: Operation[] = [
  {
    id: 'dev.ingest',
    method: 'POST',
    scope: 'project',
    path: tenant + '/dev/connections/{id}/events',
    summary: 'Принять новую ревизию объекта поставки',
    request: devInput,
    response: devReceipt,
    status: 202,
    examples: [{ body: sample, result: { id: exampleId, object_id: exampleId, state: 'APPLIED' } }, conflict],
  },
  {
    id: 'dev.objects',
    method: 'GET',
    scope: 'issue',
    path: tenant + '/issues/{id}/development',
    summary: 'Посмотреть связанные ветки, изменения, проверки и поставки',
    query: pageQuery,
    response: pageOf(developmentObject),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'dev.metrics',
    method: 'GET',
    scope: 'project',
    path: tenant + '/projects/{id}/delivery-metrics',
    summary: 'Вычислить частоту и медиану времени поставки за полуоткрытый интервал местных дат',
    query: deliveryQuery,
    response: deliveryMetrics,
    examples: [
      {
        query: { from: '2027-02-01', to: '2027-02-15', service: 'shop', environment: 'production' },
        result: { deployments: 4, frequency_per_week: 2, median_seconds: 14400, omitted: 0, delivered: 4 },
      },
      missing,
    ],
  },
]
export const noteOperations: Operation[] = [
  {
    id: 'releaseTemplate.create',
    method: 'POST',
    scope: 'project',
    path: templates,
    summary: 'Сохранить шаблон заметок к выпуску',
    request: templateInput,
    response: template,
    status: 201,
    examples: [
      {
        body: { name: 'Обновление', ...options },
        result: { id: exampleId, version: 1, name: 'Обновление', ...options },
      },
      conflict,
    ],
  },
  {
    id: 'releaseTemplate.list',
    method: 'GET',
    scope: 'project',
    path: templates,
    summary: 'Выбрать шаблон заметок',
    query: pageQuery,
    response: pageOf(template),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'releaseNotes.create',
    method: 'POST',
    scope: 'project',
    path: notes,
    summary: 'Подготовить заметки либо подтвердить создание внешнего черновика',
    request: notesInput,
    response: releaseNotes,
    examples: [{ body: note, result }, conflict],
  },
  {
    id: 'releaseNotes.preview',
    method: 'GET',
    scope: 'project',
    path: notes + '/{preview_id}',
    summary: 'Проверить отправку подтверждённых заметок',
    response: releaseNotes,
    examples: [{ result: { ...result, preview_id: exampleId } }, missing],
  },
]
