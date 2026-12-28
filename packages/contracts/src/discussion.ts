import { z } from 'zod'
import {
  id,
  version,
  tenant,
  dateTime,
  pageOf,
  pageQuery,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'
import { person } from './projects.js'
import { issueRef } from './issues.js'

const text = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes('\0') && [...s].length <= 30000)
const visibility = z.enum(['SHARED', 'INTERNAL'])
export const newComment = z.strictObject({ body: text, visibility, parent_id: id.nullable().optional() })
const comment = z.strictObject({
  attachment_count: z.int().positive().optional(),
  id,
  issue_id: id,
  parent_id: id.nullable(),
  author: person,
  visibility,
  body: z.string(),
  version,
  created_at: dateTime,
  updated_at: dateTime,
  deleted_at: dateTime.nullable(),
})
const notification = z.strictObject({
  id,
  issue: issueRef,
  actor: person,
  message: z.string().optional(),
  incident: z.strictObject({ project_key: z.string(), service_id: id, incident_id: id }).optional(),
  change: z.strictObject({ project_key: z.string(), service_id: id, change_id: id }).optional(),
  kind: z.enum(['ASSIGNED', 'MENTIONED', 'WORKFLOW', 'APPROVAL', 'PARTICIPATING', 'WATCHING', 'INCIDENT']),
  version,
  read: z.boolean(),
  created_at: dateTime,
})
const history = z.strictObject({
  id,
  issue_id: id,
  actor: person,
  version,
  action: z.string(),
  occurred_at: dateTime,
  changes: z.record(z.string(), z.strictObject({ from: z.unknown(), to: z.unknown() })),
})
const draft = z.strictObject({ body: z.string().refine((s) => !s.includes('\0') && [...s].length <= 30000) })
export const inboxQuery = pageQuery.extend({ unread_only: z.enum(['true', 'false']).optional() })
const actor = { id: uid, name: 'Иван' }
const at = '2027-01-12T10:00:00Z'
const sample = {
  id: uid,
  issue_id: uid,
  author: actor,
  visibility: 'SHARED',
  version: 1,
  body: 'Повторил на тестовом стенде.',
  parent_id: null,
  created_at: at,
  updated_at: at,
  deleted_at: null,
}
const note = {
  id: uid,
  issue: { id: uid, key: 'SHOP-42', summary: 'Чек приходит дважды' },
  actor,
  version: 1,
  kind: 'ASSIGNED',
  read: false,
  created_at: at,
}
const page = (...data: unknown[]) => ({ data, has_more: false, next_cursor: null })
const base = tenant + '/issues/{id}',
  path = tenant + '/comments/{id}',
  inbox = tenant + '/notifications'
const scope = 'issue',
  missing = errorCase(404, 'NOT_FOUND'),
  stale = errorCase(412, 'STALE_VERSION')
export const discussionOperations: Operation[] = [
  {
    id: 'comment.list',
    scope,
    method: 'GET',
    path: base + '/comments',
    query: pageQuery,
    response: pageOf(comment),
    summary: 'Обсуждение задачи',
    examples: [{ result: page(sample) }, { result: page() }],
  },
  {
    id: 'comment.create',
    scope,
    method: 'POST',
    path: base + '/comments',
    request: newComment,
    status: 201,
    response: comment,
    summary: 'Оставить комментарий или ответ',
    examples: [
      { body: { body: sample.body, visibility: 'SHARED' }, result: sample },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'comment.edit',
    scope,
    method: 'PATCH',
    path,
    match: true,
    request: z.strictObject({ body: text }),
    response: comment,
    summary: 'Исправить текст комментария',
    examples: [{ body: { body: 'Устранено' }, result: { ...sample, body: 'Устранено', version: 2 } }, stale],
  },
  {
    id: 'comment.remove',
    scope,
    method: 'DELETE',
    path,
    match: true,
    status: 204,
    summary: 'Удалить содержимое комментария',
    examples: [{}, missing],
  },
  {
    id: 'draft.get',
    scope,
    method: 'GET',
    path: base + '/comment-draft',
    response: draft,
    summary: 'Мой личный черновик ответа',
    examples: [{ result: { body: '' } }, { result: { body: 'Нужно уточнить' } }],
  },
  {
    id: 'draft.save',
    scope,
    method: 'PUT',
    path: base + '/comment-draft',
    request: draft,
    response: draft,
    summary: 'Сохранить или очистить личный черновик',
    examples: [
      { body: { body: 'К проверке' }, result: { body: 'К проверке' } },
      { body: { body: '' }, result: { body: '' } },
    ],
  },
  {
    id: 'issue.history',
    scope,
    method: 'GET',
    path: base + '/history',
    query: pageQuery,
    response: pageOf(history),
    summary: 'История изменений задачи',
    examples: [
      {
        result: page({
          id: uid,
          issue_id: uid,
          actor,
          version: 2,
          occurred_at: at,
          action: 'issue.updated',
          changes: { flagged: { from: false, to: true } },
        }),
      },
      missing,
    ],
  },
  {
    id: 'notification.list',
    scope: 'organization',
    method: 'GET',
    path: inbox,
    query: inboxQuery,
    response: pageOf(notification),
    summary: 'Мои уведомления',
    examples: [{ query: { unread_only: 'true' }, result: page(note) }, { result: page() }],
  },
  {
    id: 'notification.read',
    scope: 'organization',
    method: 'PATCH',
    path: inbox + '/{id}',
    match: true,
    request: z.strictObject({ read: z.boolean() }),
    response: notification,
    summary: 'Изменить отметку о прочтении',
    examples: [{ body: { read: true }, result: { ...note, version: 2, read: true } }, stale],
  },
  {
    id: 'events.stream',
    scope: 'organization',
    method: 'GET',
    path: tenant + '/events',
    summary: 'Изменения доступных объектов с возобновлением по Last-Event-ID',
    format: 'text/event-stream',
    response: z.string(),
    examples: [{ result: 'event: message\ndata: {"type":"resync_required"}\n\n' }, missing],
  },
]
