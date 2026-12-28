import { z } from 'zod'
import { type Operation, tenant, id, version, dateTime, exampleId as uid, errorCase } from './base.js'

export const sheetTarget = z.strictObject({
  connection_id: id,
  spreadsheet_id: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/),
  sheet: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((v) => !/[!:\\/?*[\]\p{Cc}]/u.test(v)),
  start_cell: z.string().regex(/^[A-Z]{1,3}[1-9]\d{0,6}$/),
})
export type SheetTarget = z.infer<typeof sheetTarget>
const cell = z.union([z.number(), z.string(), z.null()])
const preview = sheetTarget.pick({ connection_id: true, spreadsheet_id: true }).extend({
  id,
  version,
  range: z.string(),
  row_count: z.int().positive(),
  column_count: z.int().positive(),
  expires_at: dateTime,
  account: z.string(),
  sample: z.array(z.array(cell)),
})
const delivery = z.strictObject({
  id,
  version,
  state: z.enum(['PREVIEW', 'QUEUED', 'SENT', 'FAILED', 'CANCELLED', 'UNKNOWN']),
})
export type SheetPreview = z.infer<typeof preview>
export type SheetDelivery = z.infer<typeof delivery>
const target = { connection_id: uid, spreadsheet_id: 'demo', sheet: 'Задачи', start_cell: 'A1' }
const result = { id: uid, version: 2, state: 'QUEUED' }
const status = tenant + '/sheet-previews/{id}'
export const sheetOperations: Operation[] = [
  {
    id: 'sheets.preview',
    method: 'POST',
    scope: 'organization',
    path: tenant + '/exports/{id}/sheets/preview',
    summary: 'Показать адресата, заменяемый диапазон и примеры строк',
    request: sheetTarget,
    response: preview,
    examples: [
      {
        body: target,
        result: {
          id: uid,
          version: 1,
          connection_id: uid,
          spreadsheet_id: 'demo',
          account: 'demo',
          range: "'Задачи'!A1:A2",
          row_count: 2,
          column_count: 1,
          expires_at: '2027-01-02T18:00:00Z',
          sample: [['key'], ['SHOP-1']],
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'sheets.confirm',
    method: 'POST',
    scope: 'organization',
    path: status + '/confirm',
    summary: 'Подтвердить замену значений в выбранном диапазоне',
    match: true,
    status: 202,
    request: z.strictObject({ confirm: z.literal(true) }),
    response: delivery,
    examples: [{ body: { confirm: true }, result }, errorCase(410, 'LINK_EXPIRED')],
  },
  {
    id: 'sheets.get',
    method: 'GET',
    scope: 'organization',
    path: status,
    summary: 'Проверить отправку в Google Sheets',
    response: delivery,
    examples: [{ result }, errorCase(404, 'NOT_FOUND')],
  },
]
