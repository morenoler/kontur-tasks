import { templates, boardKinds, projectKinds } from './templates.js'
import { z } from 'zod'
import { notificationEvents, recipientGroups } from './notification-rules.js'
import { projectViews, validProjectOrder } from './navigation.js'
import {
  id,
  version,
  tenant,
  exampleId as uid,
  errorCase,
  pageQuery,
  pageOf,
  dateTime,
  type Operation,
} from './base.js'

export const dictionary = z.strictObject({ id, code: z.string(), name: z.string(), name_en: z.string() })
export const status = dictionary.extend({ category: z.enum(['TODO', 'IN_PROGRESS', 'DONE']) })
export const type = dictionary.extend({ level: z.int() })
export const person = z.strictObject({ id, name: z.string() })
export const projectRole = z.enum(['project_admin', 'member', 'viewer', 'guest', 'agent'])
export const projectUser = person.extend({ role: projectRole, assignable: z.boolean() })
const projectName = z.string().trim().min(1).max(120)
const projectKey = z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/)
const kind = z.enum(projectKinds)
export const projectTemplate = z.enum(templates)
export const schemeQuery = pageQuery.extend({ management_mode: z.enum(['TEAM', 'COMPANY']).optional() })
const schemeItem = z.strictObject({
  id,
  name: z.string(),
  management_mode: z.enum(['TEAM', 'COMPANY']),
  revision: version,
  template: projectTemplate,
  kind,
})
export type SchemeItem = z.infer<typeof schemeItem>
export const newProject = z.strictObject({
  key: projectKey,
  name: projectName,
  kind,
  template: projectTemplate,
  management_mode: z.enum(['TEAM', 'COMPANY']).optional(),
  scheme_id: id.optional(),
})
const projectView = z.enum(projectViews)
export const projectNavigation = z
  .strictObject({
    tabs: z.array(projectView).refine(validProjectOrder),
    start_view: projectView,
  })
  .refine((data) => data.tabs.includes(data.start_view))
export const notificationRules = z.partialRecord(
  z.enum(notificationEvents),
  z
    .array(z.enum(recipientGroups))
    .max(recipientGroups.length)
    .refine((groups) => new Set(groups).size === groups.length),
)
export const projectPatch = z
  .strictObject({
    name: projectName.optional(),
    navigation: projectNavigation.optional(),
    notifications: notificationRules.optional(),
    default_assignee_id: id.nullable().optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.navigation !== undefined ||
      data.notifications !== undefined ||
      data.default_assignee_id !== undefined,
  )
export const assignments = z.strictObject({
  members: z
    .array(z.strictObject({ user_id: id, role: projectRole }))
    .min(1)
    .max(2000),
  preview: z.boolean().optional(),
})
export const permissionQuery = z.strictObject({
  project_id: id,
  issue_id: id.optional(),
  user_id: id.optional(),
})
const access = z.strictObject({ permissions: z.array(z.string()) })
export const project = access.extend({
  id,
  key: projectKey,
  name: projectName,
  kind,
  management_mode: z.enum(['TEAM', 'COMPANY']),
  board_id: id,
  backlog_enabled: z.boolean().optional(),
  start_view: projectView.optional(),
  version,
  favorite: z.boolean(),
  archived_at: dateTime.nullable(),
})
export const projectDetail = project.extend({
  template: projectTemplate,
  template_revision: z.int().positive(),
  scheme_id: id,
  scheme_revision: version,
  default_security_level_id: id.nullable().optional(),
  default_assignee_id: id.nullable().optional(),
  board_kind: z.enum(boardKinds),
  can_restore: z.boolean().optional(),
  types: z.array(type),
  priorities: z.array(dictionary),
  statuses: z.array(status),
  resolutions: z.array(dictionary),
  members: z.array(projectUser),
  direct_members: z.array(projectUser).optional(),
  settings: z.record(z.string(), z.unknown()),
})
const assignmentResult = z.union([
  projectDetail,
  z.strictObject({ removed: z.array(projectUser), access_lost: z.boolean().optional() }),
])
const who = { id: uid, name: 'Анна', role: 'project_admin', assignable: true }
const sample = {
  id: uid,
  key: 'SHOP',
  name: 'Витрина',
  kind: 'SOFTWARE',
  management_mode: 'TEAM',
  board_id: uid,
  version: 1,
  favorite: false,
  archived_at: null,
  permissions: ['project.view', 'project.configure'],
}
const detail = {
  ...sample,
  template: 'STANDARD',
  template_revision: 1,
  scheme_id: uid,
  scheme_revision: 1,
  board_kind: 'BASIC',
  types: [{ id: uid, code: 'BUG', name: 'Ошибка', name_en: 'Bug', level: 0 }],
  priorities: [{ id: uid, code: 'NORMAL', name: 'Обычный', name_en: 'Normal' }],
  statuses: [{ id: uid, code: 'TODO', name: 'Открыта', name_en: 'Open', category: 'TODO' }],
  resolutions: [],
  members: [who],
  settings: { tabs: ['list', 'board'] },
}
const path = tenant + '/projects'
const scope = 'project'
const missing = errorCase(404, 'NOT_FOUND')
const stale = errorCase(412, 'STALE_VERSION')
const archived = {
  ...detail,
  archived_at: '2026-12-27T18:55:00Z',
  version: 2,
  can_restore: true,
  permissions: ['project.view'],
}
export const projectQuery = pageQuery.extend({
  q: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .refine((value) => !value.includes('\0'))
    .optional(),
  archived: z.enum(['true', 'false']).optional(),
  permission: z.literal('data.export').optional(),
})
const impact = z.strictObject({ id, version, visible_issues: z.int().nonnegative(), archived: z.boolean() })
export type ArchiveImpact = z.infer<typeof impact>
export const projectOperations: Operation[] = [
  {
    id: 'scheme.list',
    method: 'GET',
    path: tenant + '/schemes',
    scope: 'administrator',
    query: schemeQuery,
    summary: 'Получить доступные схемы проектов и номера ревизий',
    response: pageOf(schemeItem),
    examples: [
      {
        query: { management_mode: 'COMPANY' },
        result: {
          data: [
            {
              id: uid,
              name: 'Подбор',
              management_mode: 'COMPANY',
              revision: 1,
              template: 'RECRUITING',
              kind: 'BUSINESS',
            },
          ],
          next_cursor: null,
          has_more: false,
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'project.byKey',
    method: 'GET',
    path: path + '/by-key/{key}',
    scope,
    summary: 'Открыть проект по ключу, включая архивный',
    response: projectDetail,
    examples: [{ result: archived }, missing],
  },
  {
    id: 'project.impact',
    method: 'GET',
    path: path + '/{id}/archive-impact',
    scope,
    summary: 'Проверить доступные задачи перед изменением состояния проекта',
    response: impact,
    examples: [
      { result: { id: uid, version: 1, visible_issues: 5, archived: false } },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'project.archive',
    method: 'POST',
    path: path + '/{id}/archive',
    scope,
    match: true,
    summary: 'Архивировать проект',
    response: projectDetail,
    examples: [{ result: archived }, stale],
  },
  {
    id: 'project.restore',
    method: 'POST',
    path: path + '/{id}/restore',
    scope,
    match: true,
    summary: 'Восстановить проект из архива',
    response: projectDetail,
    examples: [{ result: { ...detail, version: 3 } }, stale],
  },
  {
    id: 'project.list',
    method: 'GET',
    path,
    scope: 'organization',
    summary: 'Доступные проекты по ключу или названию',
    query: projectQuery,
    response: pageOf(project),
    examples: [
      { query: { q: 'shop' }, result: { data: [sample], has_more: false, next_cursor: null } },
      { result: { data: [], has_more: false, next_cursor: null } },
    ],
  },
  {
    id: 'project.create',
    method: 'POST',
    path,
    scope: 'organization',
    summary: 'Создать проект с рабочим процессом и доской',
    request: newProject,
    response: projectDetail,
    status: 201,
    examples: [
      {
        body: { name: sample.name, key: sample.key, kind: sample.kind, template: 'STANDARD' },
        result: detail,
      },
      errorCase(409, 'PROJECT_KEY_TAKEN'),
    ],
  },
  {
    id: 'project.get',
    method: 'GET',
    path: path + '/{id}',
    scope,
    summary: 'Открыть проект и его справочники',
    response: projectDetail,
    examples: [{ result: detail }, missing],
  },
  {
    id: 'project.edit',
    method: 'PATCH',
    path: path + '/{id}',
    scope,
    summary: 'Изменить название, порядок вкладок или начальную вкладку проекта',
    request: projectPatch,
    response: projectDetail,
    match: true,
    examples: [
      { body: { name: 'Интернет-магазин' }, result: { ...detail, name: 'Интернет-магазин', version: 2 } },
      stale,
    ],
  },
  {
    id: 'project.assignments',
    method: 'PUT',
    path: path + '/{id}/members',
    scope,
    summary: 'Проверить или заменить состав проекта',
    request: assignments,
    response: assignmentResult,
    match: true,
    examples: [
      {
        body: { members: [{ user_id: uid, role: 'project_admin' }], preview: true },
        result: { removed: [] },
      },
      { body: { members: [{ user_id: uid, role: 'project_admin' }] }, result: { ...detail, version: 2 } },
    ],
  },
  {
    id: 'project.permissions',
    method: 'GET',
    path: tenant + '/permissions',
    scope,
    summary: 'Проверить доступные действия',
    query: permissionQuery,
    response: access,
    examples: [{ query: { project_id: uid }, result: { permissions: ['project.view'] } }, missing],
  },
  {
    id: 'favorites.add',
    method: 'PUT',
    path: tenant + '/favorites/{kind}/{id}',
    scope,
    summary: 'Добавить в избранное проект, задачу, доску или фильтр',
    status: 204,
    examples: [{}, missing],
  },
  {
    id: 'favorites.remove',
    method: 'DELETE',
    path: tenant + '/favorites/{kind}/{id}',
    scope,
    summary: 'Убрать из избранного проект, задачу, доску или фильтр',
    status: 204,
    examples: [{}, missing],
  },
]
