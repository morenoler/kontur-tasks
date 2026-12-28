import { displayField, fieldValues } from './fields.js'
import { z } from 'zod'
import { issueReleases, releaseLinks } from './releases.js'
import { issueTags, componentRef } from './components.js'
import {
  dateTime,
  id,
  tenant,
  exampleId as uid,
  version,
  pageOf,
  pageQuery,
  errorCase,
  type Operation,
} from './base.js'
import { dictionary, type, status, project, person } from './projects.js'

const text = (max: number) => z.string().refine((s) => !s.includes('\0') && [...s].length <= max)
const summary = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes('\0') && [...s].length <= 255)
const date = z.iso
  .date()
  .refine((s) => !s.startsWith('0000-'))
  .nullable()
const points = z
  .number()
  .nonnegative()
  .max(9999999999.99)
  .refine((n) => Number(n.toFixed(2)) === n)
  .nullable()
const seconds = z.int().nonnegative().nullable()
export const contents = z.strictObject({
  ...issueTags,
  custom_fields: fieldValues,
  summary,
  description: text(100000),
  priority_id: id,
  reporter_id: id,
  assignee_id: id.nullable(),
  security_level_id: id.nullable(),
  parent_id: id.nullable(),
  flagged: z.boolean(),
  start_date: date,
  due_date: date,
  points,
  original_seconds: seconds,
  remaining_seconds: seconds,
})
export const newIssue = contents.partial().extend({ type_id: id, summary })
export const issuePatch = contents.partial().refine((o) => Object.keys(o).length > 0)
export const issueRef = z.strictObject({ id, key: z.string(), summary })
const linkKind = z.enum(['BLOCKS', 'DUPLICATES', 'RELATES'])
export const newIssueLink = z.strictObject({ target_id: id, kind: linkKind })
const issueLink = z.strictObject({
  id,
  version,
  kind: linkKind,
  direction: z.enum(['OUTGOING', 'INCOMING', 'BOTH']),
  issue: issueRef,
  can_remove: z.boolean(),
})
export const issue = issueRef.extend({
  version,
  project_id: id,
  type_id: id,
  type,
  status_id: id,
  status,
  priority_id: id,
  priority: dictionary,
  assignee_id: id.nullable(),
  assignee: person.nullable(),
  due_date: date,
  flagged: z.boolean(),
  parent_id: id.nullable(),
  labels: z.array(z.string()),
  points,
  updated_at: dateTime,
})
export const issueDetail = issue.extend({
  custom_fields: z.array(displayField),
  archived_at: dateTime.nullable(),
  security_level_id: id.nullable(),
  security_level: person.nullable(),
  description: z.string(),
  creator: person,
  reporter: person,
  reporter_id: id,
  resolution_id: id.nullable(),
  resolution: dictionary.nullable(),
  resolved_at: dateTime.nullable(),
  parent: issueRef.nullable(),
  children: z.array(issueRef),
  links: z.array(issueLink),
  permissions: z.array(z.string()),
  start_date: date,
  created_at: dateTime,
  favorite: z.boolean(),
  watching: z.boolean(),
  voted: z.boolean(),
  vote_count: z.int().nonnegative(),
  components: z.array(componentRef),
  releases: issueReleases,
  spent_seconds: z.int().nonnegative(),
  original_seconds: seconds,
  remaining_seconds: seconds,
})
export const conversionInput = z.strictObject({
  type_id: id,
  parent_id: id.nullable().optional(),
  status_id: id.optional(),
  fields: z
    .strictObject({ custom_fields: fieldValues.optional(), assignee_id: id.nullable().optional() })
    .optional(),
})
const receipt = z.string().regex(/^[a-f0-9]{64}$/)
const placement = z.enum(['BACKLOG', 'SAME', 'INHERIT', 'REMOVE'])
export const convertIssue = conversionInput.extend({
  confirmation: receipt.optional(),
  sprint_placement: placement.optional(),
})
const convertOptions = z.strictObject({
  issue_version: version,
  type_id: id,
  workflow_version_id: id,
  statuses: z.array(status),
  fields: z.array(displayField),
})
const preview = z.strictObject({
  issue_version: version,
  type_id: id,
  status_id: id,
  parent_id: id.nullable(),
  changes_security: z.boolean(),
  hidden_fields: z.array(z.string()),
  requires_confirmation: z.boolean(),
  sprint_actions: z.array(placement),
  confirmation: receipt,
})
export type ConvertInput = z.infer<typeof convertIssue>
export type ConvertOptions = z.infer<typeof convertOptions>
export type ConvertPreview = z.infer<typeof preview>
export const changeStatus = z.strictObject({
  transition_id: id,
  fields: z.strictObject({ resolution_id: id.optional(), custom_fields: fieldValues.optional() }),
  comment: z
    .string()
    .trim()
    .min(1)
    .refine((s) => !s.includes('\0') && [...s].length <= 30000)
    .optional(),
})
export const transition = z.strictObject({
  id,
  code: z.string(),
  name: z.string(),
  name_en: z.string(),
  to_status: status,
  workflow_version_id: id,
  assign_current: z.boolean().optional(),
  fields: z.strictObject({
    custom_fields: z.array(displayField).optional(),
    resolution_id: z.strictObject({ required: z.boolean(), options: z.array(dictionary) }).optional(),
  }),
})
const home = z.strictObject({
  issues: z.array(issue),
  recent_projects: z.array(project),
  recent_issues: z.array(issueRef),
  recommendations: z.array(issueRef),
  discussions: z.array(issueRef.extend({ commented_at: dateTime })),
  favorites: z.strictObject({
    projects: z.array(project),
    issues: z.array(issueRef),
    boards: z.array(z.strictObject({ id, name: z.string(), project_key: z.string() })),
    filters: z.array(z.strictObject({ id, name: z.string() })),
  }),
})
const emptyHome = {
  issues: [],
  recent_projects: [],
  recent_issues: [],
  recommendations: [],
  discussions: [],
  favorites: { projects: [], issues: [], boards: [], filters: [] },
}
const when = '2027-01-12T10:00:00Z'
const who = { id: uid, name: 'Анна' }
export const exampleIssue = {
  id: uid,
  key: 'SHOP-42',
  summary: 'Чек приходит дважды',
  version: 1,
  project_id: uid,
  type_id: uid,
  type: { id: uid, code: 'BUG', name: 'Ошибка', name_en: 'Bug', level: 0 },
  status_id: uid,
  status: { id: uid, code: 'TODO', name: 'Открыта', name_en: 'Open', category: 'TODO' },
  priority_id: uid,
  priority: { id: uid, code: 'NORMAL', name: 'Обычный', name_en: 'Normal' },
  assignee_id: null,
  assignee: null,
  due_date: null,
  flagged: false,
  parent_id: null,
  labels: [],
  points: null,
  updated_at: when,
}
const detail = {
  ...exampleIssue,
  custom_fields: [],
  archived_at: null,
  security_level_id: null,
  security_level: null,
  description: '',
  creator: who,
  reporter: who,
  reporter_id: uid,
  resolution_id: null,
  resolution: null,
  resolved_at: null,
  parent: null,
  children: [],
  links: [],
  permissions: ['project.view', 'issue.edit', 'issue.transition'],
  start_date: null,
  created_at: when,
  favorite: false,
  watching: false,
  voted: false,
  vote_count: 0,
  original_seconds: null,
  remaining_seconds: null,
  components: [],
  releases: { fix: [], affects: [] },
  spent_seconds: 0,
}
const start = {
  id: uid,
  code: 'TODO_DOING',
  name: 'Начать',
  name_en: 'Start',
  workflow_version_id: uid,
  fields: {},
  to_status: { id: uid, code: 'DOING', name: 'В работе', name_en: 'In progress', category: 'IN_PROGRESS' },
}
const path = tenant + '/issues/{id}'
const scope = 'issue'
const missing = errorCase(404, 'NOT_FOUND')
const peer = { id: '00000000-0000-4000-8000-000000000002', key: 'PAY-7', summary: 'Проверить платёж' }
const empty = { data: [], has_more: false, next_cursor: null }
const toggle = z.strictObject({ enabled: z.boolean() })
export const cloneInput = z.strictObject({
  summary,
  include: z
    .array(z.enum(['ATTACHMENTS', 'SUBTASKS', 'LINKS']))
    .max(3)
    .refine((values) => values.length === new Set(values).size)
    .default([]),
})
const splitPair = <T extends z.ZodType>(value: T) => z.strictObject({ source: value, created: value })
const splitBoard = { board_id: id, board_version: version }
export const splitInput = z.strictObject({
  summary,
  estimates: z.strictObject({
    points: splitPair(points.unwrap()).optional(),
    original_seconds: splitPair(seconds.unwrap()).optional(),
    remaining_seconds: splitPair(seconds.unwrap()).optional(),
  }),
  destination: z.discriminatedUnion('kind', [
    z.strictObject({ ...splitBoard, kind: z.literal('BACKLOG') }),
    z.strictObject({ ...splitBoard, kind: z.literal('SPRINT'), sprint_id: id, sprint_version: version }),
  ]),
})
export type CloneInput = z.infer<typeof cloneInput>
export type SplitInput = z.infer<typeof splitInput>
const derivative = z.strictObject({ source_key: z.string(), issue: issueDetail })
export type DerivedIssue = z.infer<typeof derivative>
export const issueOperations: Operation[] = [
  {
    id: 'issue.clone',
    scope,
    method: 'POST',
    path: path + '/clone',
    match: true,
    status: 201,
    summary: 'Создать копию с выбранными вложениями, подзадачами и связями',
    request: cloneInput,
    response: derivative,
    examples: [
      {
        body: { summary: detail.summary, include: ['SUBTASKS'] },
        result: { source_key: 'SHOP-41', issue: detail },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'issue.split',
    scope,
    method: 'POST',
    path: path + '/split',
    match: true,
    status: 201,
    summary: 'Разделить задачу из бэклога с сохранением оценки',
    request: splitInput,
    response: derivative,
    examples: [
      {
        body: {
          summary: detail.summary,
          estimates: { points: { source: 5, created: 3 } },
          destination: { kind: 'BACKLOG', board_id: uid, board_version: 2 },
        },
        result: { source_key: 'SHOP-41', issue: { ...detail, points: 3 } },
      },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'issue.releases',
    scope,
    method: 'PUT',
    path: path + '/releases',
    match: true,
    summary: 'Заменить версии обнаружения и исправления',
    request: releaseLinks,
    response: issueDetail,
    examples: [
      {
        body: { fix_ids: [uid], affects_ids: [] },
        result: {
          ...detail,
          version: 2,
          releases: { fix: [{ id: uid, name: '2.1', state: 'PLANNED', archived_at: null }], affects: [] },
        },
      },
      errorCase(409, 'CONFLICT'),
    ],
  },
  ...(['watch', 'vote'] as const).map((action): Operation => ({
    id: 'issue.' + action,
    scope,
    method: 'PUT',
    path: path + '/' + action,
    summary: action === 'watch' ? 'Изменить подписку на задачу' : 'Изменить голос за задачу',
    request: toggle,
    response: toggle,
    examples: [{ body: { enabled: true }, result: { enabled: true } }, missing],
  })),
  {
    id: 'project.archivedIssues',
    method: 'GET',
    path: tenant + '/projects/{id}/archived-issues',
    scope: 'project',
    query: pageQuery,
    summary: 'Прочитать доступные задачи архивного проекта',
    response: pageOf(issue),
    examples: [
      { result: { data: [exampleIssue], next_cursor: null, has_more: false } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'home.get',
    scope: 'organization',
    method: 'GET',
    path: tenant + '/home',
    summary: 'Моя работа и избранное',
    response: home,
    examples: [{ result: emptyHome }, { result: { ...emptyHome, issues: [exampleIssue] } }],
  },
  {
    id: 'issue.create',
    scope: 'project',
    method: 'POST',
    path: tenant + '/projects/{id}/issues',
    summary: 'Завести задачу в проекте',
    request: newIssue,
    response: issueDetail,
    status: 201,
    examples: [
      { body: { type_id: uid, summary: detail.summary }, result: detail },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'issue.get',
    scope,
    method: 'GET',
    path,
    summary: 'Открыть задачу по идентификатору',
    response: issueDetail,
    examples: [{ result: detail }, missing],
  },
  {
    id: 'issue.byKey',
    scope,
    method: 'GET',
    path: tenant + '/issues/by-key/{key}',
    summary: 'Открыть задачу по текущему или прежнему ключу',
    response: issueDetail,
    examples: [{ result: detail }, missing],
  },
  {
    id: 'issue.edit',
    scope,
    method: 'PATCH',
    path,
    match: true,
    summary: 'Изменить поля задачи',
    request: issuePatch,
    response: issueDetail,
    examples: [
      {
        body: { description: 'Дважды после оплаты' },
        result: { ...detail, version: 2, description: 'Дважды после оплаты' },
      },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
  {
    id: 'issue.convertOptions',
    method: 'GET',
    path: path + '/convert/options',
    scope,
    summary: 'Проверить целевой тип, статусы и поля',
    query: z.strictObject({ type_id: id }),
    response: convertOptions,
    examples: [
      {
        query: { type_id: peer.id },
        result: {
          issue_version: 1,
          type_id: peer.id,
          workflow_version_id: uid,
          statuses: [exampleIssue.status],
          fields: [],
        },
      },
      missing,
    ],
  },
  {
    id: 'issue.convertPreview',
    method: 'POST',
    scope,
    path: path + '/convert/preview',
    read: true,
    request: conversionInput,
    response: preview,
    summary: 'Проверить последствия смены типа без записи',
    examples: [
      {
        body: { type_id: peer.id },
        result: {
          issue_version: 1,
          type_id: peer.id,
          status_id: uid,
          parent_id: null,
          changes_security: false,
          hidden_fields: [],
          requires_confirmation: false,
          sprint_actions: [],
          confirmation: 'a'.repeat(64),
        },
      },
      errorCase(422, 'VALIDATION_ERROR'),
    ],
  },
  {
    id: 'issue.convert',
    method: 'POST',
    path: path + '/convert',
    scope,
    match: true,
    request: convertIssue,
    response: issueDetail,
    summary: 'Сменить тип задачи с проверкой иерархии и версии',
    examples: [
      {
        body: { type_id: peer.id },
        result: {
          ...detail,
          version: 2,
          type_id: peer.id,
          type: { ...detail.type, id: peer.id, code: 'TASK', name: 'Задача', name_en: 'Task' },
        },
      },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'issue.link',
    scope,
    method: 'POST',
    path: path + '/links',
    match: true,
    status: 201,
    summary: 'Связать две доступные задачи по версии задачи в URL',
    request: newIssueLink,
    response: issueLink,
    examples: [
      {
        body: { target_id: peer.id, kind: 'BLOCKS' },
        result: { id: uid, version: 1, kind: 'BLOCKS', direction: 'OUTGOING', issue: peer, can_remove: true },
      },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'issue.unlink',
    scope,
    method: 'DELETE',
    path: path + '/links/{link_id}',
    match: true,
    status: 204,
    summary: 'Удалить связь с любой стороны по версии задачи в URL',
    examples: [{}, missing],
  },
  {
    id: 'issue.transitions',
    scope,
    method: 'GET',
    path: path + '/transitions',
    summary: 'Показать допустимые переходы и обязательные поля',
    response: pageOf(transition),
    examples: [{ result: { ...empty, data: [start] } }, { result: empty }],
  },
  {
    id: 'issue.transition',
    scope,
    method: 'POST',
    path: path + '/transitions',
    match: true,
    summary: 'Выполнить переход рабочего процесса',
    request: changeStatus,
    response: issueDetail,
    examples: [
      {
        body: { transition_id: uid, fields: {} },
        result: { ...detail, version: 2, status: start.to_status },
      },
      errorCase(409, 'WORKFLOW_CHANGED'),
    ],
  },
]
