import { z } from 'zod'
import { version, tenant, errorCase, type Operation } from './base.js'
const quotas = z.strictObject({
  read: z.int().min(1).max(1500),
  write: z.int().min(1).max(300),
  search: z.int().min(1).max(100),
  public_form: z.int().min(1).max(50),
})
const response = quotas.extend({ version })
export const changes = quotas.partial().refine((value) => Object.keys(value).length > 0)
const path = tenant + '/limits',
  scope = 'administrator'
const example = { read: 300, write: 60, search: 20, public_form: 10, version: 1 }
export const limitOperations: Operation[] = [
  {
    id: 'limits.get',
    method: 'GET',
    scope,
    path,
    summary: 'Лимиты запросов за одну минуту',
    response,
    examples: [{ result: example }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'limits.edit',
    method: 'PATCH',
    scope,
    path,
    summary: 'Изменить лимиты запросов организации',
    match: true,
    request: changes,
    response,
    examples: [
      { body: { search: 30 }, result: { ...example, search: 30, version: 2 } },
      errorCase(412, 'STALE_VERSION'),
    ],
  },
]
