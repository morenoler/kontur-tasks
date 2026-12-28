import { z } from 'zod'
import {
  tenant,
  id,
  dateTime,
  version,
  pageOf,
  pageQuery,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'
import { assetInput, assetPatch } from './assets.js'
import { accepted, csvExport } from './jobs.js'
import { batchPage } from './batches.js'
import { assetActions, assetMatches, assetUnits, maxSnapshotLength } from './asset-transfer-options.js'

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\0'))
const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,62}$/)
  .refine((v) => v !== 'constructor' && v !== 'prototype')
const schemaQuery = z.strictObject({ schema_id: id })
const list = pageQuery.extend(schemaQuery.shape)
const sourceInput = schemaQuery.extend({ name: text(120) })
const toggle = z.strictObject({ active: z.boolean() })
const source = sourceInput.extend({ ...toggle.shape, id, version })
const options = z.strictObject({
  can_import: z.boolean(),
  can_export: z.boolean(),
  can_token: z.boolean(),
  columns: z.array(text(75)),
})
const column = text(180)
const measurement = z.strictObject({ from: z.enum(assetUnits), to: z.enum(assetUnits) })
const mapping = z.strictObject({
  external_id: column,
  asset_key: column.optional(),
  owner_id: column.optional(),
  status: column.optional(),
  attributes: z
    .record(key, z.strictObject({ column, unit: measurement.optional() }))
    .refine((v) => Object.keys(v).length <= 100),
})
const file = schemaQuery.extend({
  source_id: id,
  type_id: id,
  format: z.enum(['CSV', 'JSON']),
  delimiter: csvExport.shape.delimiter,
  content: z.string().min(1).max(maxSnapshotLength),
  mapping,
})
const selection = schemaQuery.extend({
  asset_ids: z
    .array(id)
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids.map((v) => v.toLowerCase())).size === ids.length),
})
const patch = z
  .strictObject({
    status: assetInput.shape.status.optional(),
    owner_id: id.nullable().optional(),
    attributes: assetPatch.shape.attributes,
  })
  .refine(
    (value) =>
      !!value.status || value.owner_id !== undefined || Object.keys(value.attributes ?? {}).length > 0,
  )
const edit = selection.extend({ changes: patch })
const output = selection.extend({
  format: csvExport.shape.format,
  delimiter: csvExport.shape.delimiter,
  columns: z
    .array(text(75))
    .min(1)
    .max(104)
    .refine((items) => new Set(items).size === items.length),
})
const count = z.int().nonnegative()
const receipt = z.strictObject({
  id,
  version,
  schema_id: id,
  source_id: id.nullable(),
  submitted: z.boolean(),
  operation: z.enum(['IMPORT', 'EDIT']),
  created_at: dateTime,
  expires_at: dateTime,
  state: batchPage.shape.state,
  job_id: id.nullable(),
  total: version,
  pending: count,
  create: count,
  update: count,
  link: count,
  unchanged: count,
  conflicts: count,
})
const adjustment = z.strictObject({ field: z.string(), input: z.string(), output: z.string() })
export const assetTransferPreview = z.strictObject({
  external_id: z.string().nullable(),
  serial_number: z.string().nullable(),
  action: z.enum(assetActions),
  match: z.enum(assetMatches),
  asset_id: id.nullable(),
  before: assetInput.nullable(),
  after: assetInput.nullable(),
  normalized: z.array(adjustment),
})
const item = z.strictObject({
  row_number: version,
  expected_version: version.nullable(),
  preview: assetTransferPreview.nullable(),
  state: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'SKIPPED']),
  error_code: z.string().nullable(),
})
const plan = pageOf(item).extend({
  ...receipt.shape,
  succeeded: count,
  failed: count,
  skipped: count,
  unmapped: z.array(z.string()),
})

export type AssetSourceInput = z.infer<typeof sourceInput>
export type AssetSource = z.infer<typeof source>
export type AssetTransferOptions = z.infer<typeof options>
export type AssetTransferQuery = z.infer<typeof list>
export type AssetMapping = z.infer<typeof mapping>
export type AssetImport = z.infer<typeof file>
export type AssetBulk = z.infer<typeof edit>
export type AssetExport = z.infer<typeof output>
export type AssetReceipt = z.infer<typeof receipt>
export type AssetPreview = z.infer<typeof assetTransferPreview>
export type AssetPlan = z.infer<typeof plan>

const scope = 'project',
  base = tenant + '/assets'
const missing = errorCase(404, 'NOT_FOUND'),
  denied = errorCase(403, 'FORBIDDEN'),
  invalid = errorCase(422, 'VALIDATION_ERROR')
const page = { has_more: false, next_cursor: null },
  schema_id = uid,
  source_id = uid
const example: AssetSourceInput = { schema_id, name: 'Инвентаризация отдела' }
const registered: AssetSource = { ...example, id: uid, version: 1, active: true }
const map: AssetMapping = {
  external_id: 'Device',
  attributes: {
    serial_number: { column: 'Serial' },
    ram_gb: { column: 'RAM', unit: { from: 'MB', to: 'GB' } },
  },
}
const request: AssetImport = {
  schema_id,
  source_id,
  type_id: uid,
  format: 'CSV',
  content: 'Device,Serial,RAM\nPC-07,abc-123,16000',
  mapping: map,
}
const draft: AssetReceipt = {
  id: uid,
  version: 1,
  schema_id,
  source_id,
  submitted: false,
  operation: 'IMPORT',
  created_at: '2026-10-19T13:00:00Z',
  expires_at: '2026-10-19T13:15:00Z',
  state: 'PREVIEW',
  job_id: null,
  total: 1,
  pending: 1,
  create: 1,
  update: 0,
  link: 0,
  unchanged: 0,
  conflicts: 0,
}
const overview: AssetPlan = {
  ...draft,
  ...page,
  unmapped: [],
  succeeded: 0,
  failed: 0,
  skipped: 0,
  data: [
    {
      row_number: 1,
      expected_version: null,
      state: 'PENDING',
      error_code: null,
      preview: {
        action: 'CREATE',
        match: 'NONE',
        external_id: 'PC-07',
        serial_number: 'ABC123',
        asset_id: null,
        before: null,
        after: {
          asset_key: 'PC-07',
          type_id: uid,
          owner_id: null,
          status: 'AVAILABLE',
          attributes: { serial_number: 'ABC123', ram_gb: 16 },
        },
        normalized: [
          { field: 'serial_number', input: 'abc-123', output: 'ABC123' },
          { field: 'ram_gb', input: '16000 MB', output: '16 GB' },
        ],
      },
    },
  ],
}
export const assetImportOperations: Operation[] = [
  {
    id: 'asset.transferOptions',
    method: 'GET',
    path: base + '/transfer-options',
    scope,
    summary: 'Доступные массовые действия и поля выгрузки реестра',
    query: schemaQuery,
    response: options,
    examples: [
      {
        query: { schema_id },
        result: {
          can_import: true,
          can_export: true,
          can_token: true,
          columns: ['asset_key', 'status', 'attr.serial_number'],
        },
      },
      missing,
    ],
  },
  {
    id: 'asset.sources',
    method: 'GET',
    path: base + '/sources',
    scope,
    summary: 'Мои источники снимков в схеме',
    query: list,
    response: pageOf(source),
    examples: [{ query: { schema_id }, result: { ...page, data: [registered] } }, denied],
  },
  {
    id: 'asset.sourceCreate',
    method: 'POST',
    path: base + '/sources',
    scope,
    summary: 'Зарегистрировать источник инвентаризации',
    request: sourceInput,
    response: source,
    status: 201,
    examples: [{ body: example, result: registered }, denied],
  },
  {
    id: 'asset.sourceUpdate',
    method: 'PATCH',
    path: base + '/sources/{id}',
    scope,
    summary: 'Изменить доступность источника с отзывом токенов при отключении',
    request: toggle,
    response: source,
    match: true,
    examples: [
      { body: { active: false }, result: { ...registered, active: false, version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'asset.import',
    method: 'POST',
    path: base + '/imports',
    scope,
    summary: 'Проверить CSV или JSON и сохранить план импорта на 15 минут',
    request: file,
    response: receipt,
    examples: [{ body: request, result: draft }, invalid],
  },
  {
    id: 'asset.snapshot',
    method: 'POST',
    path: base + '/snapshots',
    scope,
    summary: 'Принять готовый снимок от источника с отдельным токеном assets',
    request: file,
    response: receipt,
    examples: [
      {
        body: { ...request, format: 'JSON', content: '[{"Device":"PC-07","Serial":"abc-123","RAM":16000}]' },
        result: { ...draft, submitted: true },
      },
      denied,
    ],
  },
  {
    id: 'asset.bulk',
    method: 'POST',
    path: base + '/bulk',
    scope,
    summary: 'Предпросмотр массового редактирования выбранных активов',
    request: edit,
    response: receipt,
    examples: [
      {
        body: { schema_id, asset_ids: [uid], changes: { status: 'REPAIR' } },
        result: { ...draft, source_id: null, operation: 'EDIT', create: 0, update: 1 },
      },
      invalid,
    ],
  },
  {
    id: 'asset.transfers',
    method: 'GET',
    path: base + '/transfers',
    scope,
    summary: 'Мои планы и инвентарные снимки для проверки',
    query: list,
    response: pageOf(receipt),
    examples: [{ query: { schema_id }, result: { ...page, data: [draft] } }, missing],
  },
  {
    id: 'asset.transfer',
    method: 'GET',
    path: base + '/transfers/{id}',
    scope,
    summary: 'Нормализация, совпадения и конфликты плана перед запуском через /batches/{id}/execute',
    query: pageQuery,
    response: plan,
    examples: [{ result: overview }, missing],
  },
  {
    id: 'asset.export',
    method: 'POST',
    path: base + '/exports',
    scope,
    status: 202,
    summary: 'Сформировать временный файл по выбранным активам и полям',
    request: output,
    response: accepted,
    examples: [
      {
        body: { schema_id, asset_ids: [uid], format: 'CSV', columns: ['asset_key', 'attr.serial_number'] },
        result: { job_id: uid, status_url: '/api/v1/tenants/' + uid + '/jobs/' + uid },
      },
      denied,
    ],
  },
]
