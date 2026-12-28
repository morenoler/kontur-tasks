import { approvalRule } from './approvals.js'
import { z } from 'zod'
import { displayField } from './fields.js'
import { accepted } from './jobs.js'
import { id, version, tenant, exampleId as uid, errorCase, type Operation } from './base.js'
import { status, type as issueType, projectTemplate } from './projects.js'
import { conditions, actions } from './workflow-rules.js'

const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !s.includes('\0'))
const state = z.strictObject({
  status_id: id,
  initial: z.boolean(),
  approval: approvalRule.optional(),
  column: z.enum(['TODO', 'IN_PROGRESS', 'DONE']),
})
export const arcForm = z.strictObject({
  resolution_id: z.strictObject({ required: z.boolean() }).optional(),
  fields: z
    .array(z.strictObject({ id, required: z.boolean() }))
    .max(200)
    .refine((items) => new Set(items.map((f) => f.id)).size === items.length)
    .optional(),
})
const transition = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/),
  name: label,
  name_en: label,
  from_status_id: id,
  to_status_id: id,
  conditions,
  actions,
  form: arcForm,
})
export const graph = z.strictObject({
  states: z.array(state).max(100),
  transitions: z.array(transition).max(500),
})
const replacement = z.strictObject({ from_status_id: id, to_status_id: id, resolution_id: id.optional() })
const replacements = z.array(replacement).max(100)
export const createDraft = z
  .strictObject({
    revision: version.optional(),
    template: projectTemplate.optional(),
    project_id: id.optional(),
  })
  .refine((body) => !(body.revision && body.template))
export const editDraft = z
  .strictObject({ graph: graph.optional(), replacements: replacements.optional() })
  .refine((body) => !!body.graph || !!body.replacements)
const affected = z.strictObject({ id, key: z.string(), name: z.string(), types: z.array(issueType) })
const brief = z.strictObject({ id, version, base_revision: version, project_id: id.nullable() })
const draft = brief.extend({
  scheme_id: id,
  graph,
  replacements,
  state: z.enum(['DRAFT', 'PUBLISHED', 'DISCARDED']),
})
const view = z.strictObject({
  id,
  name: z.string(),
  management_mode: z.enum(['TEAM', 'COMPANY']),
  revision: version,
  workflow_version_id: id,
  graph,
  projects: z.array(affected),
  revisions: z.array(version),
  drafts: z.array(brief),
  statuses: z.array(status),
  fields: z.array(displayField),
  local_only: z.boolean(),
})
export const schemeScope = z.strictObject({ project_id: id.optional() })
const diagnostic = z.strictObject({ field: z.string(), code: z.string() })
const report = z.strictObject({
  valid: z.boolean(),
  version,
  errors: z.array(diagnostic),
  missing: z.array(id),
  projects: z.array(affected),
  counts: z.array(z.strictObject({ status_id: id, count: z.int().nonnegative() })),
})
export type WorkflowGraph = z.infer<typeof graph>
export type WorkflowArc = WorkflowGraph['transitions'][number]
export type WorkflowDraft = z.infer<typeof draft>
export type CreateDraft = z.infer<typeof createDraft>
export type EditDraft = z.infer<typeof editDraft>
export type Validation = z.infer<typeof report>
export type SchemeView = z.infer<typeof view>
export type AffectedProject = z.infer<typeof affected>
const example = {
  id: uid,
  version: 1,
  base_revision: 1,
  project_id: null,
  scheme_id: uid,
  state: 'DRAFT',
  replacements: [],
  graph: {
    states: [{ status_id: uid, initial: true, column: 'TODO' }],
    transitions: [],
  },
}
const result = {
  id: uid,
  name: 'Поддержка',
  management_mode: 'TEAM',
  revision: 2,
  workflow_version_id: uid,
  graph: example.graph,
  projects: [{ id: uid, key: 'SHOP', name: 'Магазин', types: [] }],
  fields: [],
  statuses: [{ id: uid, name: 'Открыта', name_en: 'Open', code: 'TODO', category: 'TODO' }],
  drafts: [],
  revisions: [2, 1],
  local_only: false,
}
const schemes = tenant + '/schemes/{id}',
  drafts = tenant + '/drafts/{id}'
const empty = z.strictObject({})
export const workflowOperations: Operation[] = [
  {
    id: 'scheme.get',
    method: 'GET',
    path: schemes,
    query: schemeScope,
    scope: 'project',
    summary: 'Получить схему, действующую ревизию, проекты и типы',
    response: view,
    examples: [{ result }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'workflowDraft.create',
    method: 'POST',
    path: schemes + '/drafts',
    scope: 'project',
    summary: 'Начать черновик процесса от ревизии или шаблона',
    request: createDraft,
    response: draft,
    status: 201,
    examples: [{ body: { revision: 1 }, result: example }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'workflowDraft.get',
    method: 'GET',
    path: drafts,
    scope: 'project',
    summary: 'Прочитать свой черновик',
    response: draft,
    examples: [{ result: example }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'workflowDraft.edit',
    method: 'PATCH',
    path: drafts,
    scope: 'project',
    summary: 'Изменить процесс или замены статусов в черновике',
    request: editDraft,
    response: draft,
    match: true,
    examples: [{ body: { graph: example.graph }, result: example }, errorCase(412, 'STALE_VERSION')],
  },
  {
    id: 'workflowDraft.validate',
    method: 'POST',
    path: drafts + '/validate',
    scope: 'project',
    summary: 'Проверить процесс и увидеть число доступных задач по статусам',
    read: true,
    request: empty,
    response: report,
    examples: [
      {
        body: {},
        result: {
          valid: false,
          version: 1,
          errors: [{ field: 'states', code: 'NO_COMPLETION' }],
          missing: [],
          counts: [{ status_id: uid, count: 0 }],
          projects: result.projects,
        },
      },
      errorCase(409, 'WORKFLOW_CHANGED'),
    ],
  },
  {
    id: 'workflowDraft.discard',
    method: 'POST',
    path: drafts + '/discard',
    scope: 'project',
    summary: 'Закрыть черновик без изменения проекта',
    request: empty,
    response: draft,
    match: true,
    examples: [{ body: {}, result: { ...example, state: 'DISCARDED' } }, errorCase(412, 'STALE_VERSION')],
  },
  {
    id: 'workflowDraft.publish',
    method: 'POST',
    path: drafts + '/publish',
    scope: 'project',
    summary: 'Опубликовать проверенную ревизию и перенести задачи',
    request: z.strictObject({ background: z.boolean().optional() }),
    accepted,
    response: view,
    match: true,
    examples: [{ body: {}, result }, errorCase(409, 'WORKFLOW_CHANGED')],
  },
]
