import { importedFile, sourceReport } from './source-import.js'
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
import { csvColumns } from './csv.js'
import { accepted } from './jobs.js'
import { changeStatus, contents, transition } from './issues.js'
import { search } from './search.js'

const selection = z.union([
  z.strictObject({
    issues: z
      .array(z.strictObject({ id, version }))
      .min(1)
      .max(1000)
      .refine((rows) => new Set(rows.map((row) => row.id.toLowerCase())).size === rows.length),
  }),
  z.strictObject({ jql: search.shape.jql }),
])
const named = z.strictObject({ id, name: z.string() })
const moveOptions = z.strictObject({
  types: z.array(id),
  statuses: z.array(id),
  levels: z.array(named),
  components: z.array(named),
  releases: z.array(named),
  fields: z.array(named.extend({ kind: z.string() })),
  parent: z.enum(['REQUIRED', 'OPTIONAL', 'NONE']),
  assigned: z.boolean(),
  unrestricted: z.boolean(),
})
export type MoveOptions = z.infer<typeof moveOptions>
const options = z.strictObject({
  move: moveOptions.nullable(),
  total: z.int().positive(),
  projects: z.array(id),
  groups: z.array(
    z.strictObject({
      workflow_version_id: id,
      from_status_id: id,
      source: z.string(),
      example: z.string(),
      count: z.int().positive(),
      transitions: z.array(transition),
    }),
  ),
})
export type BatchOptions = z.infer<typeof options>
const mode = z.enum(['ADD', 'REMOVE', 'REPLACE'])
const edit = contents
  .omit({ parent_id: true, security_level_id: true, labels: true, component_ids: true })
  .partial()
  .extend({
    labels: z.strictObject({ mode, values: contents.shape.labels }).optional(),
    component_ids: z.strictObject({ mode, values: contents.shape.component_ids }).optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
const transitions = z
  .array(changeStatus.extend({ workflow_version_id: id, from_status_id: id.optional() }))
  .min(1)
  .max(1000)
  .refine(
    (rows) =>
      new Set(
        rows.map((r) => r.workflow_version_id.toLowerCase() + '/' + (r.from_status_id?.toLowerCase() ?? '')),
      ).size === rows.length,
  )
const empty = z.strictObject({})
const mapping = z.record(id, id)
const optionalMapping = z.record(id, id.nullable())
const move = z.strictObject({
  project_id: id,
  type_map: mapping.optional(),
  status_map: mapping.optional(),
  security_map: mapping.optional(),
  default_security_level_id: id.optional(),
  parent_id: id.nullable().optional(),
  unassign: z.boolean().optional(),
  component_map: optionalMapping.optional(),
  release_map: optionalMapping.optional(),
  field_map: optionalMapping.optional(),
})
export type BatchMove = z.infer<typeof move>
export const batchInput = z.discriminatedUnion('operation', [
  z.strictObject({ selection, operation: z.literal('EDIT'), parameters: edit }),
  z.strictObject({ selection, operation: z.literal('MOVE'), parameters: move }),
  z.strictObject({
    selection,
    operation: z.literal('TRANSITION'),
    parameters: z.strictObject({ transitions }),
  }),
  z.strictObject({ selection, operation: z.literal('ARCHIVE'), parameters: empty }),
  z.strictObject({ selection, operation: z.literal('DELETE'), parameters: empty }),
  z.strictObject({
    selection,
    operation: z.literal('SECURITY'),
    parameters: z.strictObject({ security_level_id: id.nullable() }),
  }),
])
export type BatchInput = z.infer<typeof batchInput>
export type BatchOperation = BatchInput['operation']
export type BatchEdit = z.infer<typeof edit>
const changes = z.record(z.string(), z.unknown())
const preview = z.strictObject({
  before: changes,
  after: changes,
  lost_fields: z.array(z.string()),
  access_change: z.enum(['UNCHANGED', 'HIDDEN', 'RESTRICTED', 'CHANGED']),
})
export type BatchDiff = z.infer<typeof preview>
const item = z.strictObject({
  row_number: z.int().positive(),
  group_id: id,
  root: z.boolean(),
  issue_id: id.nullable(),
  key: z.string().nullable(),
  expected_version: version.nullable(),
  workflow_version_id: id.nullable(),
  scheme_version_id: id.nullable(),
  state: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'SKIPPED']),
  error_code: z.string().nullable(),
  preview: preview.nullable(),
})
export type BatchItem = z.infer<typeof item>
export const batchPage = pageOf(item).extend({
  source_report: sourceReport.optional(),
  id,
  version,
  operation: z.enum(['EDIT', 'TRANSITION', 'ARCHIVE', 'DELETE', 'SECURITY', 'MOVE', 'IMPORT']),
  actor_id: id,
  job_id: id.nullable(),
  expires_at: dateTime,
  state: z.enum(['PREVIEW', 'EXECUTING', 'FINISHED', 'CANCELLED', 'EXPIRED']),
  total: z.int().positive(),
  pending: z.int().nonnegative(),
  succeeded: z.int().nonnegative(),
  failed: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
})
export type BatchPage = z.infer<typeof batchPage>
const base = tenant + '/batches',
  path = base + '/{id}',
  scope = 'organization'
const sample: BatchPage = {
  id: uid,
  version: 1,
  operation: 'EDIT',
  actor_id: uid,
  job_id: null,
  state: 'PREVIEW',
  expires_at: '2026-12-28T13:15:00Z',
  total: 1,
  pending: 1,
  succeeded: 0,
  failed: 0,
  skipped: 0,
  data: [
    {
      row_number: 1,
      group_id: uid,
      root: true,
      issue_id: uid,
      key: 'APP-1',
      expected_version: 2,
      workflow_version_id: uid,
      scheme_version_id: uid,
      state: 'PENDING',
      error_code: null,
      preview: {
        before: { flagged: false },
        after: { flagged: true },
        lost_fields: [],
        access_change: 'UNCHANGED',
      },
    },
  ],
  has_more: false,
  next_cursor: null,
}
const importCsv = z.strictObject({
  project_id: id,
  mode: z.enum(['CREATE', 'UPSERT']),
  csv: z.string().min(1).max(524288),
  delimiter: z.enum([',', ';', '\t']),
  mapping: z.partialRecord(z.enum(csvColumns), z.string().min(1).max(180)),
  default_type_id: id.optional(),
  create_unknown: z.boolean().optional(),
})
export type ImportCsv = z.infer<typeof importCsv>
export const batchOperations: Operation[] = [
  {
    id: 'import.preview',
    scope,
    method: 'POST',
    path: tenant + '/imports/preview',
    summary: 'Проверить CSV или выгрузку из другой системы, показать сопоставление и зависимости',
    request: z.union([importCsv, importedFile]),
    response: batchPage,
    examples: [
      {
        body: {
          project_id: uid,
          mode: 'CREATE',
          csv: 'Название;Тип\nПодготовить договор;Задача',
          delimiter: ';',
          mapping: { summary: 'Название', type: 'Тип' },
        },
        result: {
          ...sample,
          operation: 'IMPORT',
          data: [
            {
              ...sample.data[0]!,
              issue_id: null,
              key: null,
              expected_version: null,
              preview: {
                before: {},
                after: { summary: 'Подготовить договор' },
                access_change: 'UNCHANGED',
                lost_fields: [],
              },
            },
          ],
        },
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'batch.options',
    scope,
    method: 'POST',
    read: true,
    path: base + '/options',
    summary: 'Сгруппировать доступные переходы по редакции и статусу',
    request: selection,
    response: options,
    examples: [
      {
        body: { issues: [{ id: uid, version: 1 }] },
        result: {
          total: 1,
          projects: [uid],
          move: null,
          groups: [
            {
              workflow_version_id: uid,
              from_status_id: uid,
              source: 'Открыта',
              example: 'APP-1',
              count: 1,
              transitions: [],
            },
          ],
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'batch.preview',
    scope,
    method: 'POST',
    path: base + '/preview',
    summary: 'Проверить выборку и сохранить план на 15 минут',
    request: batchInput,
    response: batchPage,
    examples: [
      {
        body: { selection: { jql: 'project = APP' }, operation: 'EDIT', parameters: { flagged: true } },
        result: sample,
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'batch.get',
    scope,
    method: 'GET',
    path,
    summary: 'Состояние строк собственного плана',
    query: pageQuery,
    response: batchPage,
    examples: [{ result: sample }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'batch.execute',
    scope,
    method: 'POST',
    path: path + '/execute',
    summary: 'Подтвердить план и запустить фоновое задание',
    match: true,
    status: 202,
    request: z.strictObject({ confirm: z.literal(true) }),
    response: accepted,
    errors: [410],
    examples: [
      {
        body: { confirm: true },
        result: { job_id: uid, status_url: tenant.replace('{tenant_id}', uid) + '/jobs/' + uid },
      },
      errorCase(410, 'LINK_EXPIRED'),
    ],
  },
]
