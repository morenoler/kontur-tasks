import { z } from 'zod'
import {
  id,
  tenant,
  version,
  dateTime,
  exampleId as uid,
  pageQuery,
  pageOf,
  errorCase,
  type Operation,
} from './base.js'
import { mediaForName } from './file-types.js'

const name = z.string().min(1).max(200)
const link = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value)
      return !url.username && !url.password && value.startsWith('https://') && !/[\p{Cc}\s\\]/u.test(value)
    } catch {
      return false
    }
  })
const meta = z.strictObject({
  kind: z.literal('FILE').optional(),
  filename: name.refine((value) => !!mediaForName(value)),
  size_bytes: z.int().positive(),
  media_type: z.string().min(1).max(128),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  selection_id: id.optional(),
  comment_id: id.optional(),
})
const reference = z.strictObject({
  kind: z.literal('LINK'),
  filename: name
    .trim()
    .min(1)
    .refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s)),
  url: link,
  comment_id: id.optional(),
})
export const reservation = z.union([meta, reference])
export type Reservation = z.infer<typeof reservation>
const query = pageQuery.extend({ comment_id: id.optional() })
export type AttachmentQuery = z.infer<typeof query>
const attachment = z.strictObject({
  id,
  issue_id: id,
  version,
  comment_id: id.nullable(),
  kind: z.enum(['FILE', 'LINK']),
  uploader_id: id,
  filename: name,
  size_bytes: z.int().positive().nullable(),
  media_type: z.string().nullable(),
  url: z.string().nullable(),
  state: z.enum(['PENDING', 'SCANNING', 'READY', 'REJECTED']),
  reason: z
    .enum(['CHECKSUM', 'TYPE_MISMATCH', 'INFECTED', 'EXPIRED', 'SIZE_MISMATCH', 'ACCESS_CHANGED'])
    .nullable(),
  expires_at: dateTime.nullable(),
  created_at: dateTime,
  can_remove: z.boolean(),
})
export type Attachment = z.infer<typeof attachment>
const accepted = z.strictObject({ id, version, scan_id: id, state: z.literal('SCANNING') })
export type ScanAccepted = z.infer<typeof accepted>
const path = tenant + '/attachments/{id}',
  list = tenant + '/issues/{id}/attachments'
const scope = 'issue',
  missing = errorCase(404, 'NOT_FOUND')
const sample = { filename: 'Отчёт.txt', size_bytes: 5, media_type: 'text/plain' }
const result = {
  ...sample,
  id: uid,
  issue_id: uid,
  uploader_id: uid,
  comment_id: null,
  version: 1,
  kind: 'FILE',
  state: 'PENDING',
  url: null,
  reason: null,
  can_remove: true,
  expires_at: '2027-01-15T10:15:00Z',
  created_at: '2027-01-15T10:00:00Z',
}
export const attachmentOperations: Operation[] = [
  {
    id: 'attachment.list',
    method: 'GET',
    scope,
    path: list,
    summary: 'Вложения задачи либо доступного комментария',
    query,
    response: pageOf(attachment),
    examples: [{ result: { data: [result], has_more: false, next_cursor: null } }, missing],
  },
  {
    id: 'attachment.reserve',
    method: 'POST',
    scope,
    path: list,
    status: 201,
    summary: 'Зарезервировать загрузку на 15 минут либо добавить HTTPS-ссылку',
    request: reservation,
    response: attachment,
    examples: [{ body: { ...sample, sha256: 'a'.repeat(64) }, result }, errorCase(413, 'PAYLOAD_TOO_LARGE')],
  },
  {
    id: 'attachment.get',
    method: 'GET',
    scope,
    path,
    summary: 'Прочитать состояние вложения',
    response: attachment,
    examples: [{ result }, missing],
  },
  {
    id: 'attachment.upload',
    method: 'PUT',
    scope,
    path: path + '/content',
    status: 204,
    match: true,
    summary: 'Однократно загрузить содержимое в карантин',
    request: z.string(),
    requestFormat: 'application/octet-stream',
    examples: [{ body: 'hello' }, errorCase(410, 'LINK_EXPIRED')],
  },
  {
    id: 'attachment.complete',
    method: 'POST',
    scope,
    path: path + '/complete',
    status: 202,
    match: true,
    summary: 'Начать проверку загруженного объекта',
    response: accepted,
    examples: [
      { result: { id: uid, scan_id: uid, version: 2, state: 'SCANNING' } },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'attachment.content',
    method: 'GET',
    scope,
    path: path + '/content',
    summary: 'Скачать проверенный файл',
    format: 'application/octet-stream',
    response: z.string(),
    examples: [{ result: 'hello' }, missing],
  },
  {
    id: 'attachment.remove',
    method: 'DELETE',
    scope,
    path,
    status: 204,
    match: true,
    summary: 'Удалить выбранное вложение с проверкой ссылок на объект',
    examples: [{}, errorCase(412, 'STALE_VERSION')],
  },
]
