import { z } from 'zod'
import {
  id,
  version,
  tenant,
  exampleId as uid,
  errorCase,
  pageQuery,
  pageOf,
  type Operation,
} from './base.js'
import { projectRole, person } from './projects.js'

export const accessName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/\p{Cc}/u.test(value))
const userIds = z.array(id).max(2000)
export const newGroup = z.strictObject({ name: accessName, user_ids: userIds })
export const groupPatch = newGroup
  .partial()
  .extend({ active: z.boolean().optional() })
  .refine((o) => Object.keys(o).length > 0)
const group = newGroup.extend({ id, version, active: z.boolean() })

export const accessSubject = z.union([
  z.strictObject({ user_id: id }),
  z.strictObject({ group_id: id }),
  z.strictObject({ role: projectRole }),
])
export const newLevel = z.strictObject({ name: accessName, members: z.array(accessSubject).min(1).max(2000) })
export const levelPatch = newLevel
  .partial()
  .extend({ active: z.boolean().optional() })
  .refine((o) => Object.keys(o).length > 0)
const level = newLevel.extend({ id, version, active: z.boolean(), project_id: id })
export type AccessSubject = z.infer<typeof accessSubject>
export type Group = z.infer<typeof group>
export type SecurityLevel = z.infer<typeof level>
export type PageQuery = z.infer<typeof pageQuery>

const groups = tenant + '/groups'
const levels = tenant + '/projects/{id}/security-levels'
const item = tenant + '/security-levels/{id}'
const g = { name: 'Юристы', user_ids: [uid] }
const l = { name: 'Договоры', members: [{ role: 'project_admin' }, { group_id: uid }] }
const sampleGroup = { ...g, id: uid, version: 1, active: true }
const sampleLevel = { ...l, id: uid, project_id: uid, version: 1, active: true }
const page = (row: unknown) => ({ data: [row], has_more: false, next_cursor: null })
const denied = errorCase(403, 'FORBIDDEN')
const missing = errorCase(404, 'NOT_FOUND')
const stale = errorCase(412, 'STALE_VERSION')
const conflict = errorCase(409, 'CONFLICT')

export const accessOperations: Operation[] = [
  {
    id: 'group.list',
    method: 'GET',
    scope: 'administrator',
    path: groups,
    summary: 'Получить группы и состав',
    query: pageQuery,
    response: pageOf(group),
    examples: [{ result: page(sampleGroup) }, denied],
  },
  {
    id: 'group.get',
    method: 'GET',
    scope: 'administrator',
    path: groups + '/{id}',
    summary: 'Получить состав группы',
    response: group,
    examples: [{ result: sampleGroup }, missing],
  },
  {
    id: 'group.create',
    method: 'POST',
    scope: 'administrator',
    path: groups,
    summary: 'Создать группу',
    request: newGroup,
    response: group,
    status: 201,
    examples: [{ body: g, result: sampleGroup }, conflict],
  },
  {
    id: 'group.edit',
    method: 'PATCH',
    scope: 'administrator',
    path: groups + '/{id}',
    summary: 'Изменить группу или её состав',
    match: true,
    request: groupPatch,
    response: group,
    examples: [{ body: { active: false }, result: { ...sampleGroup, active: false, version: 2 } }, stale],
  },
  {
    id: 'project.groups',
    method: 'GET',
    scope: 'project',
    path: tenant + '/projects/{id}/access-groups',
    summary: 'Выбрать группу для настройки проекта',
    query: pageQuery,
    response: pageOf(person),
    examples: [{ result: page({ id: uid, name: g.name }) }, denied],
  },
  {
    id: 'project.availableLevels',
    method: 'GET',
    scope: 'project',
    path: tenant + '/projects/{id}/available-levels',
    summary: 'Выбрать допустимое ограничение видимости задачи',
    query: pageQuery,
    response: pageOf(person),
    examples: [{ result: page({ id: uid, name: l.name }) }, denied],
  },
  {
    id: 'security.list',
    method: 'GET',
    scope: 'project',
    path: levels,
    summary: 'Получить уровни видимости проекта',
    query: pageQuery,
    response: pageOf(level),
    examples: [{ result: page(sampleLevel) }, denied],
  },
  {
    id: 'security.get',
    method: 'GET',
    scope: 'project',
    path: item,
    summary: 'Получить уровень видимости',
    response: level,
    examples: [{ result: sampleLevel }, missing],
  },
  {
    id: 'security.create',
    method: 'POST',
    scope: 'project',
    path: levels,
    summary: 'Создать уровень видимости',
    request: newLevel,
    response: level,
    status: 201,
    examples: [{ body: l, result: sampleLevel }, conflict],
  },
  {
    id: 'security.edit',
    method: 'PATCH',
    scope: 'project',
    path: item,
    summary: 'Изменить уровень видимости',
    match: true,
    request: levelPatch,
    response: level,
    examples: [{ body: { active: false }, result: { ...sampleLevel, active: false, version: 2 } }, stale],
  },
]
