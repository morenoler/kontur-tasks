import { z } from 'zod'
import { tenant, id, version, exampleId as uid, errorCase, type Operation } from './base.js'
import { createPortal, servicePortal, grantFields, type NewPortal } from './service.js'

const grants = grantFields.shape.grants
const role = z.strictObject({ role: z.enum(['agent', 'project_admin']), grants })
const roleInput = z.strictObject({
  data: z
    .array(role)
    .length(2)
    .refine(
      (rows) =>
        new Set(rows.map((r) => r.role)).size === 2 &&
        rows.every(
          (r) => r.grants.length === 5 && r.grants.every((g) => g.field !== 'requests' || !g.can_write),
        ),
    ),
})
const policy = roleInput.extend({ version })
const routeQuery = z.strictObject({
  service_name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !v.includes('\0')),
})
const route = z.strictObject({ project_id: id, queue_id: id, fallback: z.boolean() })
export type ProfileRoleInput = z.infer<typeof roleInput>
export type ProfileRolePolicy = z.infer<typeof policy>
export type BrandRoute = z.infer<typeof route>

const scope = 'project',
  base = tenant + '/service/brands',
  item = base + '/{id}',
  rolePath = item + '/profile-roles'
const sample: NewPortal = {
  project_id: uid,
  slug: 'service',
  name: 'Поддержка',
  channels: ['PORTAL'],
  routes: [],
  theme: '#124456',
  locale: 'ru',
  team_ids: [],
  assistant: '',
  enabled: true,
}
const settings: ProfileRoleInput = {
  data: (['agent', 'project_admin'] as const).map((role) => ({
    role,
    grants: (['products', 'terms', 'notes', 'organizations', 'requests'] as const).map((field) => ({
      field,
      can_read: role === 'project_admin',
      can_write: role === 'project_admin' && field !== 'requests',
    })),
  })),
}
const denied = errorCase(403, 'FORBIDDEN')
export const serviceBrandOperations: Operation[] = [
  {
    id: 'service.organizationOptions',
    method: 'GET',
    scope,
    path: item + '/organization-options',
    summary: 'Доступные организации бренда для редактирования профиля',
    response: z.strictObject({ data: z.array(z.strictObject({ id, name: z.string() })) }),
    examples: [{ result: { data: [] } }, denied],
  },
  {
    id: 'service.createBrand',
    method: 'POST',
    scope,
    path: base,
    status: 201,
    summary: 'Открыть бренд с отдельным префиксом портала',
    request: createPortal,
    response: servicePortal,
    examples: [
      { body: sample, result: { ...sample, id: uid, brand_id: uid, version: 1, services: [] } },
      errorCase(409, 'CONFLICT'),
    ],
  },
  {
    id: 'service.brandRoute',
    method: 'GET',
    scope,
    path: item + '/route',
    summary: 'Проверить проект назначения и очередь по названию услуги',
    query: routeQuery,
    response: route,
    examples: [
      { query: { service_name: 'Оборудование' }, result: { project_id: uid, queue_id: uid, fallback: true } },
      denied,
    ],
  },
  {
    id: 'service.profileRoles',
    method: 'GET',
    scope,
    path: rolePath,
    summary: 'Полномочия ролей на поля профиля бренда',
    response: policy,
    examples: [{ result: { ...settings, version: 1 } }, denied],
  },
  {
    id: 'service.setProfileRoles',
    method: 'PUT',
    scope,
    path: rolePath,
    summary: 'Заменить полномочия ролей на поля профиля бренда',
    match: true,
    request: roleInput,
    response: policy,
    examples: [{ body: settings, result: { ...settings, version: 2 } }, errorCase(412, 'STALE_VERSION')],
  },
]
