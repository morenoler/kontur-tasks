import { z } from 'zod'
import { mediaForName } from './file-types.js'
import { id, version, tenant, exampleId as uid, errorCase, type Operation } from './base.js'

const meta = z.strictObject({
  filename: z.string().refine((n) => !!mediaForName(n)),
  size_bytes: z.int().positive(),
  media_type: z.string().min(1).max(128),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
const reservation = meta
  .extend({ request_id: id.optional(), form_revision_id: id.optional() })
  .refine((r) => !!r.request_id !== !!r.form_revision_id)
const result = meta
  .omit({ sha256: true })
  .extend({
    id,
    version,
    state: z.enum(['PENDING', 'SCANNING', 'READY', 'REJECTED']),
    reason: z.string().nullable(),
  })
export type ServiceUpload = z.infer<typeof result>
export type ServiceReservation = z.infer<typeof reservation>
const failed = errorCase(404, 'NOT_FOUND')
const sample = { filename: 'sample.txt', size_bytes: 5, media_type: 'text/plain' }
const example = { ...sample, id: uid, version: 1, state: 'PENDING', reason: null }
function uploads(portal: boolean): Operation[] {
  const scope = portal ? 'portal' : 'project'
  const base = tenant + (portal ? '/portal/{slug}' : '/service')
  const path = base + '/uploads/{id}'
  const prefix = portal ? 'portal' : 'service'
  return [
    {
      id: prefix + '.uploadReserve',
      method: 'POST',
      scope,
      path: base + (portal ? '/uploads' : '/requests/{id}/uploads'),
      summary: 'Зарезервировать приватное вложение на 24 часа',
      status: 201,
      request: portal ? reservation : meta,
      response: result,
      examples: [
        {
          body: { ...sample, sha256: 'a'.repeat(64), ...(portal ? { form_revision_id: uid } : {}) },
          result: example,
        },
        failed,
      ],
    },
    {
      id: prefix + '.uploadStatus',
      method: 'GET',
      scope,
      path,
      summary: 'Проверить состояние своей загрузки',
      response: result,
      examples: [{ result: example }, failed],
    },
    {
      id: prefix + '.uploadContent',
      method: 'PUT',
      scope,
      path: path + '/content',
      match: true,
      status: 204,
      request: z.string(),
      requestFormat: 'application/octet-stream',
      summary: 'Отправить файл на проверку содержимого',
      examples: [{ body: 'hello' }, errorCase(410, 'LINK_EXPIRED')],
    },
    {
      id: prefix + '.uploadComplete',
      method: 'POST',
      scope,
      path: path + '/complete',
      match: true,
      status: 202,
      response: result,
      summary: 'Завершить передачу и поставить файл в очередь проверки',
      examples: [{ result: { ...example, version: 2, state: 'SCANNING' } }, failed],
    },
  ]
}
export const serviceUploadOperations: Operation[] = [
  ...uploads(true),
  ...uploads(false),
  {
    id: 'portal.file',
    method: 'GET',
    path: tenant + '/portal/{slug}/requests/{id}/attachments/{file_id}',
    scope: 'portal',
    summary: 'Скачать проверенный файл обращения или общего ответа',
    format: 'application/octet-stream',
    response: z.string(),
    examples: [{ result: 'hello' }, failed],
  },
]
