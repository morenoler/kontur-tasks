import { z } from 'zod'
import {
  id,
  version,
  tenant,
  pageQuery,
  pageOf,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'

const name = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes('\0') && [...s].length <= 120)
export const newComponent = z.strictObject({
  name,
  lead_id: id.nullable().optional(),
  auto_assign: z.boolean().optional(),
  active: z.boolean().optional(),
})
export const editComponent = newComponent.partial().refine((v) => Object.keys(v).length > 0)
export const component = z.strictObject({
  id,
  version,
  project_id: id,
  name,
  lead_id: id.nullable(),
  auto_assign: z.boolean(),
  active: z.boolean(),
})
export const componentRef = component.pick({ id: true, name: true, active: true })
export type Component = z.infer<typeof component>
export type ComponentRef = z.infer<typeof componentRef>
export type CreateComponent = z.infer<typeof newComponent>
export type EditComponent = z.infer<typeof editComponent>
const selected = z
  .array(id)
  .refine((values) => new Set(values.map((v) => v.toLowerCase())).size === values.length)
const label = z
  .string()
  .min(1)
  .refine((s) => !/\s|\0/u.test(s) && [...s.normalize('NFC')].length <= 64)
export const issueTags = {
  labels: z
    .array(label)
    .refine((values) => new Set(values.map((v) => v.normalize('NFC').toLowerCase())).size === values.length),
  component_ids: selected,
}
const list = tenant + '/projects/{id}/components',
  path = tenant + '/components/{id}',
  scope = 'project'
const sample = { name: 'Аналитика', lead_id: uid, auto_assign: true, active: true }
const created = { ...sample, id: uid, version: 1, project_id: uid }
export const componentOperations: Operation[] = [
  {
    id: 'component.list',
    method: 'GET',
    path: list,
    scope,
    query: pageQuery,
    response: pageOf(component),
    summary: 'Компоненты проекта, включая неактивные',
    examples: [
      { result: { data: [created], has_more: false, next_cursor: null } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'component.create',
    method: 'POST',
    path: list,
    scope,
    status: 201,
    request: newComponent,
    response: component,
    summary: 'Добавить компонент проекта',
    examples: [{ body: sample, result: created }, errorCase(409, 'CONFLICT')],
  },
  {
    id: 'component.edit',
    method: 'PATCH',
    path,
    scope,
    match: true,
    request: editComponent,
    response: component,
    summary: 'Изменить компонент или прекратить его использование',
    examples: [
      { body: { active: false }, result: { ...created, active: false, version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
]
