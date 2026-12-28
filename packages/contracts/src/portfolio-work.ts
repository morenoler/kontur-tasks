import { z } from 'zod'
import { tenant, id, exampleId as uid, type Operation, errorCase } from './base.js'
import { batchPage } from './batches.js'
import { type, status, dictionary, person } from './projects.js'
import { newIssue } from './issues.js'
import { discoveryText } from './discovery.js'

export const workSources = ['JIRA', 'AZURE_DEVOPS'] as const
const external = discoveryText(255)
const workFile = z.strictObject({
  project_id: id,
  source: z.enum(workSources),
  origin: discoveryText(128),
  file: z.string().min(1).max(524288),
  team_field: external.optional(),
  points_field: external.optional(),
  start_field: external.optional(),
})
const mapping = z.strictObject({ external, target_id: id })
const byName = (rows: { external: string }[]) => new Set(rows.map((r) => r.external)).size === rows.length
const workImport = workFile.extend({
  type_id: id,
  teams: z.array(mapping).min(1).max(1000).refine(byName),
  statuses: z
    .array(mapping.extend({ resolution_id: id.optional() }))
    .min(1)
    .max(1000)
    .refine(byName),
  update_existing: z.boolean(),
})
export const workRow = z.strictObject({
  external_id: external,
  native_id: external.nullable(),
  team: external,
  status: external,
  ...newIssue.pick({ summary: true, start_date: true, due_date: true, points: true }).shape,
})
const analysis = z.strictObject({
  count: z.int().positive(),
  teams: z.array(external),
  statuses: z.array(external),
  target_teams: z.array(person),
  target_types: z.array(type),
  target_statuses: z.array(status),
  priorities: z.array(dictionary),
  resolutions: z.array(dictionary),
})
export type WorkFile = z.infer<typeof workFile>
export type WorkImport = z.infer<typeof workImport>
export type WorkRow = z.infer<typeof workRow>
export type WorkAnalysis = z.infer<typeof analysis>
export const workLimit = 1000

const example: WorkFile = {
  project_id: uid,
  source: 'JIRA',
  origin: 'store',
  file: JSON.stringify({
    issues: [
      { key: 'APP-1', fields: { summary: 'Заказ', team: { name: 'Checkout' }, status: { name: 'Open' } } },
    ],
  }),
}
const path = tenant + '/portfolio/imports'
export const portfolioWorkOperations: Operation[] = [
  {
    id: 'portfolio.inspectWork',
    scope: 'project',
    method: 'POST',
    read: true,
    path: path + '/inspect',
    summary: 'Разобрать выгрузку Jira или Azure DevOps и получить доступные соответствия',
    request: workFile,
    response: analysis,
    examples: [
      {
        body: example,
        result: {
          count: 1,
          teams: ['Checkout'],
          statuses: ['Open'],
          target_teams: [{ id: uid, name: 'Заказы' }],
          target_types: [{ id: uid, code: 'EPIC', name: 'Эпик', name_en: 'Epic', level: 1 }],
          target_statuses: [{ id: uid, code: 'TODO', name: 'Открыта', name_en: 'Open', category: 'TODO' }],
          priorities: [],
          resolutions: [],
        },
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'portfolio.previewWork',
    scope: 'project',
    method: 'POST',
    path: path + '/preview',
    request: workImport,
    response: batchPage,
    summary: 'Подготовить импорт работ и переходов для подтверждения через /batches/{id}/execute',
    examples: [
      {
        body: {
          ...example,
          type_id: uid,
          teams: [{ external: 'Checkout', target_id: uid }],
          statuses: [{ external: 'Open', target_id: uid }],
          update_existing: false,
        },
        result: {
          id: uid,
          version: 1,
          operation: 'IMPORT',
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
              issue_id: null,
              key: null,
              expected_version: null,
              workflow_version_id: uid,
              scheme_version_id: uid,
              state: 'PENDING',
              error_code: null,
              preview: {
                before: {},
                after: { external_id: 'APP-1', summary: 'Заказ', team_id: uid, status_id: uid },
                lost_fields: [],
                access_change: 'UNCHANGED',
              },
            },
          ],
          has_more: false,
          next_cursor: null,
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
]
