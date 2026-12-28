import { z } from 'zod'
import {
  errorCase,
  exampleId as sample,
  id,
  pageOf,
  pageQuery,
  tenant,
  version,
  type Operation,
} from './base.js'
import { projectRole, type as issueType } from './projects.js'

export const fieldKind = z.enum([
  'TEXT',
  'LONG_TEXT',
  'NUMBER',
  'DATE',
  'DATETIME',
  'CHECKBOX',
  'SINGLE_SELECT',
  'MULTI_SELECT',
  'USER',
  'URL',
])
export const fieldOperation = z.enum(['CREATE', 'VIEW', 'EDIT', 'TRANSITION'])
export const fieldValue = z
  .union([
    z
      .string()
      .max(100000)
      .refine((s) => !s.includes('\0')),
    z.number(),
    z.boolean(),
    z.array(id).max(200),
  ])
  .nullable()
export const fieldValues = z.record(id, fieldValue).refine((v) => Object.keys(v).length <= 200)
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !s.includes('\0'))
const option = z.strictObject({ id, name: label, active: z.boolean() })
const screen = z.strictObject({
  operation: fieldOperation,
  position: z.int().min(0).max(10000),
  required: z.boolean(),
})
const context = z.strictObject({
  project_id: id.nullable(),
  type_id: id.nullable(),
  default_value: fieldValue,
  screens: z.array(screen).min(1).max(4),
})
const roles = z.array(projectRole).max(5)
export const newField = z.strictObject({
  name: label,
  kind: fieldKind,
  contexts: z.array(context).min(1).max(200),
  options: z.array(option.extend({ id: id.optional() })).max(200),
  read_roles: roles.min(1),
  write_roles: roles,
})
export const fieldPatch = newField
  .omit({ kind: true })
  .partial()
  .extend({ active: z.boolean().optional() })
  .refine((o) => Object.keys(o).length > 0)
const definition = newField.extend({
  id,
  version,
  active: z.boolean(),
  project_id: id.nullable(),
  options: z.array(option),
})
export const displayField = screen.omit({ operation: true }).extend({
  id,
  name: label,
  kind: fieldKind,
  value: fieldValue,
  options: z.array(option),
  writable: z.boolean(),
})
export const configurationQuery = z.strictObject({
  type_id: id,
  operation: fieldOperation,
  issue_id: id.optional(),
})
const configuration = z.strictObject({
  types: z.array(issueType),
  type_id: id,
  operation: fieldOperation,
  fields: z.array(displayField),
  workflow_version_id: id,
  initial_status_id: id,
})
export const convertField = z.strictObject({
  kind: fieldKind,
  labels: z.array(label).min(1).max(200).optional(),
})
export type Conversion = z.infer<typeof convertField>
export const migrateField = convertField.extend({ preview: z.string().min(1).max(4096) })
const estimate = z.strictObject({
  count: z.int().nonnegative(),
  invalid: z.int().nonnegative(),
  preview: z.string().nullable(),
})
export type FieldValue = z.infer<typeof fieldValue>
export type FieldKind = z.infer<typeof fieldKind>
export type FieldOperation = z.infer<typeof fieldOperation>
export type FieldDefinition = z.infer<typeof definition>
export type FieldContext = z.infer<typeof context>
export type DisplayField = z.infer<typeof displayField>
export type FieldConfiguration = z.infer<typeof configuration>
export type FieldEstimate = z.infer<typeof estimate>
export type FieldQuery = z.infer<typeof configurationQuery>
export type NewField = z.infer<typeof newField>
export type FieldPatch = z.infer<typeof fieldPatch>
const project = tenant + '/projects/{id}'
const operation = 'CREATE'
const data = {
  name: 'Количество',
  kind: 'TEXT',
  options: [],
  read_roles: ['member', 'project_admin'],
  write_roles: ['project_admin'],
  contexts: [
    {
      project_id: null,
      type_id: null,
      default_value: null,
      screens: [{ operation, position: 0, required: false }],
    },
  ],
}
const number = { kind: 'NUMBER' }
const invalid = errorCase(422, 'VALIDATION_ERROR')
function catalog(local: boolean): Operation[] {
  const scope = local ? 'project' : 'administrator'
  const prefix = local ? 'projectField.' : 'sharedField.'
  const path = (local ? project : tenant) + '/fields'
  const item = path + '/{field_id}'
  const result = { ...data, version: 1, id: sample, project_id: local ? sample : null, active: true }
  return [
    {
      id: prefix + 'list',
      method: 'GET',
      path,
      scope,
      query: pageQuery,
      summary: 'Настройки пользовательских полей',
      response: pageOf(definition),
      examples: [
        { result: { data: [result], has_more: false, next_cursor: null } },
        errorCase(403, 'FORBIDDEN'),
      ],
    },
    {
      id: prefix + 'create',
      method: 'POST',
      path,
      scope,
      status: 201,
      summary: 'Добавить пользовательское поле и настроить экраны',
      request: newField,
      response: definition,
      examples: [{ body: data, result }, invalid],
    },
    {
      id: prefix + 'edit',
      method: 'PATCH',
      path: item,
      scope,
      match: true,
      summary: 'Обновить правила, варианты или область действия поля',
      request: fieldPatch,
      response: definition,
      examples: [{ body: { active: false }, result: { ...result, active: false, version: 2 } }, invalid],
    },
    {
      id: prefix + 'preview',
      method: 'POST',
      path: item + '/preview',
      scope,
      read: true,
      summary: 'Проверить совместимость значений поля с новым типом',
      request: convertField,
      response: estimate,
      examples: [
        { body: number, result: { count: 2, invalid: 0, preview: 'v1.example' } },
        { body: number, result: { count: 2, invalid: 1, preview: null } },
      ],
    },
    {
      id: prefix + 'migrate',
      method: 'POST',
      path: item + '/migrate',
      scope,
      match: true,
      summary: 'Применить проверенное преобразование поля и значений',
      request: migrateField,
      response: definition,
      examples: [
        { body: { ...number, preview: 'v1.example' }, result: { ...result, ...number, version: 2 } },
        errorCase(409, 'CONFLICT'),
      ],
    },
  ]
}
export const fieldOperations: Operation[] = [
  ...catalog(true),
  ...catalog(false),
  {
    id: 'project.configuration',
    method: 'GET',
    path: project + '/configuration',
    scope: 'project',
    summary: 'Показать типы, правила и доступные поля экрана',
    query: configurationQuery,
    response: configuration,
    examples: [
      {
        query: { operation, type_id: sample },
        result: {
          operation,
          type_id: sample,
          types: [{ id: sample, code: 'TASK', name: 'Задача', name_en: 'Task', level: 0 }],
          fields: [],
          workflow_version_id: sample,
          initial_status_id: sample,
        },
      },
      invalid,
    ],
  },
]
