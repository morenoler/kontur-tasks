import { z } from 'zod'
import { id } from './base.js'
import { csvColumns } from './csv.js'

export const sources = ['JIRA', 'TRELLO', 'ASANA', 'GITHUB', 'YOUTRACK', 'LINEAR'] as const
const source = z.enum(sources)
export type SourceKind = z.infer<typeof source>
const lookup = z.record(z.string().trim().min(1).max(255), id.nullable()).optional()
export const importedFile = z.strictObject({
  source,
  project_id: id,
  origin: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine((v) => !v.includes('\0'))
    .optional(),
  file: z.string().min(1).max(524288),
  default_type_id: id,
  subtask_type_id: id.optional(),
  mapping: z.strictObject({ types: lookup, statuses: lookup, assignees: lookup }).optional(),
})
export type ImportedFile = z.infer<typeof importedFile>
export const sourceReport = z.strictObject({
  source,
  origin: z.string(),
  field_report: z
    .array(
      z.strictObject({
        field: z.string().max(180),
        target: z.enum(csvColumns).nullable(),
        status: z.enum(['IMPORTED', 'MAPPED', 'SKIPPED']),
        count: z.int().positive(),
      }),
    )
    .optional(),
  unmapped_fields: z.array(z.string()),
  existing: z.int().nonnegative(),
  unmapped_values: z.array(
    z.strictObject({ field: z.enum(['type', 'status', 'assignee']), value: z.string() }),
  ),
})
export type SourceReport = z.infer<typeof sourceReport>
