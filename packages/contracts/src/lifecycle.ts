import { z } from 'zod'
import {
  id,
  version,
  tenant,
  dateTime,
  pageQuery,
  pageOf,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'

export const lifecycleActions = ['archive', 'unarchive', 'delete', 'restore'] as const
export type LifecycleAction = (typeof lifecycleActions)[number]
const state = z.enum(['ARCHIVED', 'TRASH'])
const query = pageQuery.extend({ state })
export type LifecycleQuery = z.infer<typeof query>
const item = z.strictObject({
  id,
  key: z.string(),
  version,
  summary: z.string(),
  is_root: z.boolean(),
  changed_at: dateTime,
  expires_at: dateTime.nullable(),
})
export type LifecycleItem = z.infer<typeof item>
const result = z.strictObject({
  id,
  key: z.string(),
  version,
  state: state.or(z.literal('ACTIVE')),
  operation_id: id,
  changed_count: z.int().positive(),
  expires_at: dateTime.nullable(),
})
export type LifecycleResult = z.infer<typeof result>
const example = { id: uid, key: 'APP-2', version: 2, expires_at: null }
const commands: Record<LifecycleAction, [string, LifecycleResult['state']]> = {
  archive: ['Архивировать задачу и активные подзадачи', 'ARCHIVED'],
  unarchive: ['Восстановить из архива задачи одной операции', 'ACTIVE'],
  delete: ['Переместить задачу с подзадачами в корзину на 30 суток', 'TRASH'],
  restore: ['Вернуть задачи из корзины с сохранением состояния архива', 'ACTIVE'],
}
export const lifecycleOperations: Operation[] = [
  {
    id: 'issue.lifecycle',
    scope: 'project',
    method: 'GET',
    path: tenant + '/projects/{id}/lifecycle',
    query,
    response: pageOf(item),
    summary: 'Архив или корзина задач проекта',
    examples: [
      {
        query: { state: 'ARCHIVED' },
        result: {
          data: [
            { ...example, summary: 'Подготовить отчёт', is_root: true, changed_at: '2026-12-20T12:00:00Z' },
          ],
          has_more: false,
          next_cursor: null,
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  ...lifecycleActions.map((action): Operation => ({
    id: 'issue.' + action,
    scope: 'issue',
    method: action === 'delete' ? 'DELETE' : 'POST',
    path: tenant + '/issues/{id}' + (action === 'delete' ? '' : '/' + action),
    match: true,
    response: result,
    summary: commands[action][0],
    examples: [
      {
        result: {
          ...example,
          operation_id: uid,
          changed_count: 1,
          state: commands[action][1],
          expires_at: action === 'delete' ? '2027-01-19T12:00:00Z' : null,
        },
      },
      errorCase(409, 'CONFLICT'),
    ],
  })),
]
