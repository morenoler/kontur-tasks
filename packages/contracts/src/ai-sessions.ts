import { z } from 'zod'
import { tenant, exampleId as uid, type Operation, errorCase, pageQuery, pageOf } from './base.js'
import { aiRequest, aiReceipt, aiSummary, aiSession, aiApproval } from './ai-model.js'
import { modelName } from './ai-settings.js'

const usage = z.strictObject({
  day: z.iso.date(),
  model: modelName,
  currency: z.string(),
  requests: z.int().nonnegative(),
  metered: z.int().nonnegative(),
  input_tokens: z.int().nonnegative(),
  output_tokens: z.int().nonnegative(),
  cost: z.string().regex(/^\d+(\.\d{1,6})?$/),
})
const report = z.strictObject({ data: z.array(usage), daily_requests: z.int(), monthly_dialogs: z.int() })
export type AiReport = z.infer<typeof report>
const route = tenant + '/ai/sessions'
const session = route + '/{id}'
const created = { id: uid, version: 1, state: 'CREATED' }
const result = {
  ...created,
  mode: 'NOTES',
  created_at: '2026-01-05T12:00:00Z',
  updated_at: '2026-01-05T12:00:00Z',
}
const missing = errorCase(404, 'NOT_FOUND')
export const aiSessionOperations: Operation[] = [
  {
    id: 'ai.start',
    scope: 'organization',
    method: 'POST',
    path: route,
    status: 201,
    summary: 'Поставить сессию в очередь без права записи в задачи',
    request: aiRequest,
    response: aiReceipt,
    examples: [
      {
        body: { mode: 'NOTES', instruction: 'Согласовать сроки', targets: { project_id: uid } },
        result: created,
      },
      errorCase(403, 'FEATURE_DISABLED'),
    ],
  },
  {
    id: 'ai.list',
    scope: 'organization',
    method: 'GET',
    path: route,
    summary: 'Мои сессии и их состояния',
    query: pageQuery,
    response: pageOf(aiSummary),
    examples: [
      { result: { data: [result], next_cursor: null, has_more: false } },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'ai.session',
    scope: 'organization',
    method: 'GET',
    path: session,
    summary: 'Результаты с повторной проверкой источников',
    response: aiSession,
    examples: [{ result: { ...result, review: null, failure: null, results: [] } }, missing],
  },
  {
    id: 'ai.apply',
    scope: 'organization',
    method: 'POST',
    path: session + '/apply',
    summary: 'Подтвердить выбранные действия по отпечатку плана',
    match: true,
    request: aiApproval,
    response: aiReceipt,
    examples: [
      {
        body: { digest: 'a'.repeat(64), selected_action_ids: [uid] },
        result: { id: uid, state: 'APPLIED', version: 4 },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'ai.cancel',
    scope: 'organization',
    method: 'POST',
    path: session + '/cancel',
    summary: 'Отменить сессию и удалить черновик',
    match: true,
    request: z.strictObject({}),
    response: aiReceipt,
    examples: [{ body: {}, result: { id: uid, version: 2, state: 'CANCELLED' } }, missing],
  },
  {
    id: 'aiAdmin.usage',
    scope: 'administrator',
    method: 'GET',
    path: tenant + '/organization/ai/usage',
    summary: 'Расходы за 31 день по дате UTC, модели и валюте',
    response: report,
    examples: [{ result: { data: [], daily_requests: 0, monthly_dialogs: 0 } }, errorCase(403, 'FORBIDDEN')],
  },
]
