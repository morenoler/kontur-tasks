import { z } from 'zod'
import { tenant, pageQuery, pageOf, id, version, exampleId, errorCase, type Operation } from './base.js'

export const catalogKind = z.enum(['types', 'statuses', 'priorities', 'resolutions'])
export const catalogQuery = pageQuery.extend({
  active: z.enum(['true', 'false']).optional(),
  project_id: id.optional(),
})
const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((v) => !v.includes('\0'))
const values = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  name,
  name_en: name,
  position: z.int().min(0).max(1000000),
  category: z.enum(['TODO', 'IN_PROGRESS', 'DONE']).optional(),
  level: z.int().min(-1).max(1).optional(),
  parent_levels: z.array(z.int().min(0).max(1)).max(2).optional(),
})
export const catalogPatch = values
  .omit({ code: true })
  .partial()
  .extend({ active: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0)
const entry = values.extend({
  id,
  version,
  active: z.boolean(),
  usage: z.strictObject({ issues: z.int().nonnegative(), projects: z.int().nonnegative() }),
})
export type CatalogKind = z.infer<typeof catalogKind>
export type CatalogQuery = z.infer<typeof catalogQuery>
export type CatalogEntry = z.infer<typeof entry>
export type AddEntry = z.infer<typeof values>
export type EditEntry = z.infer<typeof catalogPatch>
const scope = 'administrator'
const path = tenant + '/catalogs/{kind}'
const body = { code: 'PENDING', name: 'Ожидает', name_en: 'Pending', position: 3, category: 'IN_PROGRESS' }
const result = { ...body, id: exampleId, version: 1, active: true, usage: { issues: 0, projects: 0 } }
export const catalogOperations: Operation[] = [
  {
    id: 'catalog.list',
    method: 'GET',
    scope,
    path,
    summary: 'Показать справочник и использование в доступных задачах',
    query: catalogQuery,
    response: pageOf(entry),
    examples: [
      { query: { active: 'true' }, result: { data: [result], has_more: false, next_cursor: null } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'catalog.create',
    method: 'POST',
    scope,
    path,
    status: 201,
    summary: 'Добавить значение справочника',
    request: values,
    response: entry,
    examples: [{ body, result }, errorCase(409, 'CONFLICT')],
  },
  {
    id: 'catalog.edit',
    method: 'PATCH',
    scope,
    path: path + '/{id}',
    match: true,
    summary: 'Обновить значение справочника, отключить или включить его',
    request: catalogPatch,
    response: entry,
    examples: [
      { body: { active: false }, result: { ...result, active: false, version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
]
