import { sql } from 'kysely'
import type {} from '../../db/src/subscription-schema.js'
import type { Context } from './context.js'
export type FilterRole = 'OWNER' | 'VIEW' | 'EDIT'
export function filterRole(user: string, alias: 'filters' | 'saved' = 'filters') {
  const f = sql.id(alias)
  return sql<FilterRole>`case when ${f}.owner_id=${user}::uuid then 'OWNER' else
   (select g.role from public.filter_grants g where g.tenant_id=${f}.tenant_id and g.filter_id=${f}.id and g.subject_id=${user}::uuid)
 end`
}
export function filterVisible(ctx: Pick<Context, 'user_id'>, alias: 'filters' | 'saved' = 'filters') {
  return sql<boolean>`(${filterRole(ctx.user_id, alias)}) is not null`
}
