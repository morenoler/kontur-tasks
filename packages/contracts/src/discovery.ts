import { z } from 'zod'
import {
  id,
  version,
  pageQuery,
  pageOf,
  errorCase,
  tenant,
  exampleId as uid,
  type Operation,
} from './base.js'
import { fieldKinds, ideaOrders, ideaStages, layouts } from './discovery-options.js'

export const discoveryText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\0'))
export const discoveryDate = z.iso.date().refine((date) => !date.startsWith('0000-'))
const name = discoveryText(120)
const type = z.strictObject({ id, name, active: z.boolean() })
const field = z
  .strictObject({
    key: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .refine((k) => k !== 'constructor' && k !== 'prototype'),
    name,
    kind: z.enum(fieldKinds),
    required: z.boolean(),
    options: z.array(name).max(100),
  })
  .refine(
    (f) => (f.kind === 'CHOICE') === f.options.length > 0 && new Set(f.options).size === f.options.length,
  )

const grant = z
  .strictObject({
    user_id: id,
    role: z.enum(['CREATOR', 'CONTRIBUTOR']),
    allow_create: z.boolean(),
  })
  .refine((g) => g.role === 'CONTRIBUTOR' || !g.allow_create)
const settings = z.strictObject({
  types: z
    .array(type.partial({ id: true }))
    .min(1)
    .max(100),
  fields: z.array(field).max(50),
  grants: z.array(grant).max(2000),
})
const capabilities = z.strictObject({
  can_manage: z.boolean(),
  can_create: z.boolean(),
  can_edit: z.boolean(),
  can_contribute: z.boolean(),
})
const config = settings.extend({ project_id: id, version, types: z.array(type), ...capabilities.shape })
const viewInput = z.strictObject({
  name,
  layout: z.enum(layouts),
  ordering: z.enum(ideaOrders),
  stage: z.enum(ideaStages).nullable(),
})
const view = viewInput.extend({ id, version, project_id: id })
const project = z.strictObject({ id, key: z.string(), name })
const user = z.strictObject({ id, name: z.string() })
const search = pageQuery.extend({ q: discoveryText(120).optional() })

export type DiscoverySettings = z.infer<typeof settings>
export type DiscoveryGrant = z.infer<typeof grant>
export type IdeaField = z.infer<typeof field>
export type DiscoveryConfig = z.infer<typeof config>
export type DiscoveryCapabilities = z.infer<typeof capabilities>
export type DiscoveryViewInput = z.infer<typeof viewInput>
export type DiscoveryView = z.infer<typeof view>
export type DiscoveryProject = z.infer<typeof project>
export type DiscoverySearch = z.infer<typeof search>

const scope = 'project'
const root = tenant + '/projects/{id}/discovery'
const views = root + '/views'
const item = tenant + '/discovery/views/{id}'
const missing = errorCase(404, 'NOT_FOUND')
const stale = errorCase(412, 'STALE_VERSION')
const denied = errorCase(403, 'FORBIDDEN')
const empty = { data: [], has_more: false, next_cursor: null }
const input: DiscoverySettings = {
  types: [{ id: uid, name: 'Гипотеза', active: true }],
  fields: [{ key: 'region', name: 'Регион', kind: 'TEXT', required: false, options: [] }],
  grants: [{ user_id: uid, role: 'CREATOR', allow_create: false }],
}
const sample = {
  ...input,
  project_id: uid,
  version: 1,
  can_manage: true,
  can_edit: true,
  can_create: true,
  can_contribute: true,
}
const layout: DiscoveryViewInput = {
  name: 'На оценке',
  layout: 'MATRIX',
  ordering: 'RICE',
  stage: 'EVALUATING',
}
const saved = { id: uid, version: 1, project_id: uid, ...layout }
export const discoveryOperations: Operation[] = [
  {
    id: 'discovery.projects',
    method: 'GET',
    scope,
    path: tenant + '/discovery/projects',
    summary: 'Доступные продуктовые проекты',
    query: search,
    response: pageOf(project),
    examples: [{ result: empty }, denied],
  },
  {
    id: 'discovery.members',
    method: 'GET',
    scope,
    path: root + '/members',
    summary: 'Действующие участники продуктового проекта',
    query: search,
    response: pageOf(user),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'discovery.settings',
    method: 'GET',
    scope,
    path: root,
    summary: 'Типы идей, поля и мои возможности. Назначения видны администратору',
    response: config,
    examples: [{ result: sample }, missing],
  },
  {
    id: 'discovery.configure',
    method: 'PUT',
    scope,
    path: root,
    match: true,
    summary: 'Настроить типы идей, поля и роли участников',
    request: settings,
    response: config,
    examples: [{ body: input, result: { ...sample, version: 2 } }, stale],
  },
  {
    id: 'discovery.views',
    method: 'GET',
    scope,
    path: views,
    summary: 'Общие представления идей',
    query: pageQuery,
    response: pageOf(view),
    examples: [{ result: { ...empty, data: [saved] } }, missing],
  },
  {
    id: 'discovery.createView',
    method: 'POST',
    scope,
    path: views,
    status: 201,
    summary: 'Сохранить общее представление идей',
    request: viewInput,
    response: view,
    examples: [{ body: layout, result: saved }, denied],
  },
  {
    id: 'discovery.updateView',
    method: 'PUT',
    scope,
    path: item,
    match: true,
    summary: 'Изменить общее представление идей',
    request: viewInput,
    response: view,
    examples: [{ body: layout, result: { ...saved, version: 2 } }, stale],
  },
  {
    id: 'discovery.deleteView',
    method: 'DELETE',
    scope,
    path: item,
    match: true,
    status: 204,
    summary: 'Удалить общее представление идей',
    examples: [{ status: 204 }, stale],
  },
]
