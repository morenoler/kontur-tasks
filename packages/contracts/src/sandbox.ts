import { z } from 'zod'
import { projectKinds } from './templates.js'
import { dateTime, errorCase, exampleId as uid, id, tenant, version, type Operation } from './base.js'
import { projectRole, dictionary, status, projectNavigation } from './projects.js'
import { projectActions } from './project-actions.js'
import { assignment } from './workflow-rules.js'
import { builtInFields } from './workflow-options.js'

const channel = z.enum(['stable', 'preview'])
const project = z.strictObject({ project_id: id })
const options = project.extend({
  sandbox: z.boolean(),
  channel,
  statuses: z.array(status),
  roles: z.array(projectRole),
  active_status_ids: z.array(id),
  resolutions: z.array(dictionary),
})
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/)
const grant = z.strictObject({
  role: projectRole,
  action: z.enum(projectActions),
  effect: z.enum(['ALLOW', 'DENY']),
})
// Формат переносит только команды из закрытого перечня. Значения полей,
// учётные записи, UUID, произвольные подписи и URL не входят в пакет.
const condition = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('role'), role: projectRole }),
  z.strictObject({ op: z.literal('permission'), action: z.enum(projectActions) }),
  z.strictObject({ op: z.literal('assigned_to_me') }),
  z.strictObject({ op: z.literal('children_done') }),
  z.strictObject({ op: z.literal('has_field'), field: z.enum(builtInFields) }),
])
const action = z.discriminatedUnion('op', [
  assignment,
  z.strictObject({ op: z.literal('flag'), value: z.boolean() }),
  z.strictObject({ op: z.literal('notify'), to: z.enum(['reporter', 'creator', 'assignee']) }),
])
const state = z.strictObject({ code, initial: z.boolean(), column: z.enum(['TODO', 'IN_PROGRESS', 'DONE']) })
const transition = z.strictObject({
  code,
  from: code,
  to: code,
  conditions: z.array(condition).max(32),
  actions: z.array(action).max(32),
  resolution_required: z.boolean(),
})
const exclusion = z.enum([
  'IDENTITIES',
  'CONNECTIONS',
  'ISSUES',
  'TRANSITION_NAMES',
  'APPROVALS',
  'CUSTOM_FIELDS',
])
export const sandboxPackage = z.strictObject({
  format: z.literal(1),
  source_channel: channel,
  source_sandbox: z.boolean(),
  project_kind: z.enum(projectKinds),
  navigation: projectNavigation,
  workflow: z.strictObject({
    states: z.array(state).min(1).max(100),
    transitions: z.array(transition).max(500),
  }),
  roles: z.array(projectRole).max(5),
  grants: z.array(grant).max(2000),
  exclusions: z.array(exclusion).max(6),
})
const replacement = z.strictObject({ from_status_id: id, to_status_id: id, resolution_id: id.optional() })
export const sandboxInput = project.extend({
  package: sandboxPackage,
  status_map: z.array(z.strictObject({ code, status_id: id })).max(100),
  role_map: z.array(z.strictObject({ from: projectRole, to: projectRole })).max(5),
  replacements: z.array(replacement).max(100).optional(),
})
const warning = z.enum([
  'SOURCE_PREVIEW',
  'LOCAL_COPY',
  'REPLACE_ROLE_GRANTS',
  'KEEP_LOCAL_IDENTITIES',
  'TRANSITION_CODES',
])
const preview = project.extend({
  id,
  version,
  valid: z.boolean(),
  expires_at: dateTime,
  errors: z.array(z.strictObject({ field: z.string(), code: z.string() })),
  warnings: z.array(warning),
  changes: z.strictObject({ workflow: z.boolean(), roles: z.boolean(), navigation: z.boolean() }),
  missing: z.array(id),
})
const publish = z.strictObject({ confirm: z.literal(true) })
const published = project.extend({
  id,
  version,
  project_version: version,
  policy_version: version,
  workflow_revision: version,
})

export type SandboxOptions = z.infer<typeof options>
export type SandboxPackage = z.infer<typeof sandboxPackage>
export type SandboxInput = z.infer<typeof sandboxInput>
export type SandboxPreview = z.infer<typeof preview>
export type SandboxPublished = z.infer<typeof published>

const sample: SandboxPackage = {
  format: 1,
  source_channel: 'stable',
  source_sandbox: false,
  project_kind: 'SOFTWARE',
  navigation: { tabs: ['summary', 'board', 'list', 'releases', 'calendar', 'timeline'], start_view: 'board' },
  workflow: {
    states: [
      { code: 'TODO', initial: true, column: 'TODO' },
      { code: 'DONE', initial: false, column: 'DONE' },
    ],
    transitions: [
      { code: 'CLOSE', from: 'TODO', to: 'DONE', conditions: [], actions: [], resolution_required: true },
    ],
  },
  roles: ['member'],
  grants: [{ role: 'member', action: 'issue.delete', effect: 'DENY' }],
  exclusions: ['IDENTITIES', 'CONNECTIONS', 'ISSUES', 'TRANSITION_NAMES'],
}
const target = { project_id: uid }
const done = '10000000-0000-4000-8000-000000000022'
const input: SandboxInput = {
  ...target,
  package: sample,
  status_map: [
    { code: 'TODO', status_id: uid },
    { code: 'DONE', status_id: done },
  ],
  role_map: [{ from: 'member', to: 'member' }],
}
const result: SandboxPreview = {
  ...target,
  id: uid,
  version: 1,
  expires_at: '2027-01-15T12:15:00Z',
  valid: true,
  changes: { workflow: true, roles: true, navigation: true },
  errors: [],
  warnings: ['LOCAL_COPY', 'KEEP_LOCAL_IDENTITIES'],
  missing: [],
}
const scope = 'administrator'
const path = tenant + '/sandbox'
export const sandboxOperations: Operation[] = [
  {
    id: 'sandbox.options',
    scope,
    method: 'GET',
    path: path + '/options',
    summary: 'Доступные статусы и роли целевого проекта',
    query: project,
    response: options,
    examples: [
      {
        query: target,
        result: {
          ...target,
          sandbox: true,
          channel: 'preview',
          roles: ['member'],
          statuses: [{ id: uid, code: 'TODO', name: 'Открыта', name_en: 'Open', category: 'TODO' }],
          active_status_ids: [uid],
          resolutions: [],
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'sandbox.export',
    scope,
    method: 'POST',
    path: path + '/export',
    summary: 'Выгрузить конфигурацию проекта без пользователей и подключений',
    request: project,
    response: sandboxPackage,
    examples: [{ body: target, result: sample }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'sandbox.preview',
    scope,
    method: 'POST',
    path: path + '/preview',
    summary: 'Проверить сопоставления и подготовить перенос настроек',
    request: sandboxInput,
    response: preview,
    examples: [
      { body: input, result },
      {
        body: { ...input, status_map: [] },
        result: { ...result, valid: false, errors: [{ field: 'status_map', code: 'MAPPING_REQUIRED' }] },
      },
    ],
  },
  {
    id: 'sandbox.publish',
    scope,
    method: 'POST',
    path: path + '/{id}/publish',
    summary: 'Применить явно подтверждённый перенос настроек',
    match: true,
    request: publish,
    response: published,
    examples: [
      {
        body: { confirm: true },
        result: {
          ...target,
          id: uid,
          version: 2,
          project_version: 3,
          policy_version: 2,
          workflow_revision: 1,
        },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
]
