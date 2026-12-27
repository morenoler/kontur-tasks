import type { MembershipRole, Db, Tx } from '../../db/src/index.js'
import { getMembership, withTenant } from '../../db/src/index.js'
import type { Subject } from './audit.js'
import { Problem } from './errors.js'

export interface Context extends Subject {
  membership_id: string
  role: MembershipRole
  access_revision: string
  locale: string
  timezone: string
}
export function manager(ctx: Pick<Context, 'role'>) {
  return ctx.role === 'admin' || ctx.role === 'owner'
}
export function requireManager(ctx: Pick<Context, 'role'>) {
  if (!manager(ctx)) throw new Problem('FORBIDDEN')
}
export async function asMember<T>(db: Db, subject: Subject, fn: (tx: Tx, ctx: Context) => Promise<T>) {
  const first = await getMembership(db, subject.tenant_id, subject.user_id)
  if (!first) throw new Problem('NOT_FOUND')
  return withTenant(db, subject.tenant_id, async (tx) => {
    return fn(tx, await activeContext(tx, subject, first.id))
  })
}
export async function activeContext(tx: Tx, subject: Subject, membershipId?: string): Promise<Context> {
  const membership = await tx
    .selectFrom('memberships as m')
    .innerJoin('tenants as t', 't.id', 'm.tenant_id')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['m.id as membership_id', 'm.role', 't.access_revision', 'u.locale', 'u.timezone'])
    .where('m.tenant_id', '=', subject.tenant_id)
    .$if(!!membershipId, (q) => q.where('m.id', '=', membershipId!))
    .where('m.user_id', '=', subject.user_id)
    .where('m.state', '=', 'ACTIVE')
    .where('t.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .executeTakeFirst()
  if (!membership) throw new Problem('NOT_FOUND')
  return { ...subject, ...membership }
}
