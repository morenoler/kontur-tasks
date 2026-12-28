import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import {
  scimUserInput,
  scimGroupInput,
  scimPatch,
  type UserInput,
  type DirectoryKind,
} from '../../contracts/src/scim.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { saveGroup, getGroup } from './access.js'
import { changeMember } from './members.js'
import { Problem } from './errors.js'
import { personById, groupById } from './scim-read.js'
import { checkStamp, patchGroup, patchPerson, readScim, ScimProblem } from './scim-model.js'

export interface Change {
  body: unknown
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  id?: string
  stamp?: string
  base: string
  tokenId: string
}
const updated = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
function record(tx: Tx, ctx: Context, c: Change, resource: DirectoryKind, id: string) {
  const event = ({ POST: 'created', PATCH: 'updated', PUT: 'replaced', DELETE: 'deleted' } as const)[c.method]
  return audit(tx, ctx, {
    target_type: 'scim_' + resource,
    target_id: id,
    action: 'scim.' + resource + '.' + event,
    changes: { credential_id: c.tokenId },
  })
}
function account(input: UserInput, authorize: (email: string) => string) {
  const email = authorize(input.userName)
  // The directory, recovery address and OIDC identity use the same verified
  // work address. Secondary e-mails never control a login.
  const primary = input.emails?.filter((e) => e.primary)
  if (primary && (primary.length > 1 || (primary.length === 1 && authorize(primary[0]!.value) !== email)))
    throw new ScimProblem('invalidValue')
  const fullName = [input.name?.givenName, input.name?.familyName].filter(Boolean).join(' ')
  const name = input.displayName ?? input.name?.formatted ?? (fullName || email.split('@')[0]!)
  if (name.length > 160) throw new ScimProblem('invalidValue')
  const state: 'ACTIVE' | 'DISABLED' = input.active === false ? 'DISABLED' : 'ACTIVE'
  return { email, name, state }
}
async function closeCredentials(tx: Tx, ctx: Context, user_id: string, removeBinding: boolean) {
  const time = new Date()
  await tx
    .updateTable('sessions')
    .set({ revoked_at: time })
    .where('user_id', '=', user_id)
    .where('revoked_at', 'is', null)
    .execute()
  await tx
    .updateTable('personal_tokens')
    .set({ ...updated, revoked_at: time })
    .where('tenant_id', '=', ctx.tenant_id)
    .where('user_id', '=', user_id)
    .where('revoked_at', 'is', null)
    .execute()
  if (removeBinding) await tx.deleteFrom('oidc_links').where('user_id', '=', user_id).execute()
}
async function detachUser(tx: Tx, user_id: string) {
  const links = await tx
    .deleteFrom('group_members')
    .where('user_id', '=', user_id)
    .returning('group_id')
    .execute()
  if (!links.length) return
  // A group's membership changed even if its display name did not.
  await tx
    .updateTable('groups')
    .set(updated)
    .where(
      'id',
      'in',
      links.map((g) => g.group_id),
    )
    .execute()
}
export async function writePerson(tx: Tx, ctx: Context, c: Change, authorize: (email: string) => string) {
  const { tenant_id } = ctx
  if (c.method === 'POST') {
    const input = readScim(scimUserInput, c.body)
    const data = account(input, authorize)
    const user = await tx
      .insertInto('users')
      .values({ ...data, directory_owner: tenant_id, password_hash: '!', email_verified_at: null })
      .onConflict((o) => o.column('email').doNothing())
      .returning('id')
      .executeTakeFirst()
    if (!user) throw new Problem('CONFLICT')
    await tx
      .insertInto('memberships')
      .values({ tenant_id, user_id: user.id, state: data.state, role: 'member' })
      .execute()
    const row = await tx
      .insertInto('scim_users')
      .values({ tenant_id, user_id: user.id, external_id: input.externalId ?? null })
      .returning('id')
      .executeTakeFirstOrThrow()
    await record(tx, ctx, c, 'users', row.id)
    return (await personById(tx, row.id, c.base)).data
  }
  const id = c.id!
  const { data: before, localId: user_id } = await personById(tx, id, c.base)
  checkStamp(before.meta.version, c.stamp)
  const membership = await tx
    .selectFrom('memberships')
    .select(['id', 'version', 'role', 'state'])
    .where('user_id', '=', user_id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  if (membership.role === 'owner' || membership.role === 'admin' || user_id === ctx.user_id)
    throw new Problem('FORBIDDEN')
  const remove = c.method === 'DELETE'
  const raw = c.method === 'PATCH' ? patchPerson(before, readScim(scimPatch, c.body)) : c.body
  const input = remove ? undefined : readScim(scimUserInput, raw)
  const next = input
    ? account(input, authorize)
    : {
        email: 'deleted-' + randomUUID() + '@directory.invalid',
        name: 'Deleted user',
        state: 'DISABLED' as const,
      }
  const renamed = before.userName !== next.email
  if (next.state !== 'ACTIVE' || renamed) await closeCredentials(tx, ctx, user_id, renamed || remove)
  if (remove) await detachUser(tx, user_id)
  // The standard membership command protects the final project administrator
  // and emits the same audit and permission invalidations as a manual change.
  if (membership.state !== next.state)
    await changeMember(tx, ctx, membership.id, Number(membership.version), { state: next.state })
  await tx
    .updateTable('users')
    .set({ ...updated, ...next })
    .where('id', '=', user_id)
    .where('directory_owner', '=', tenant_id)
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('scim_users')
    .set({ ...updated, external_id: input?.externalId ?? null, deleted_at: remove ? new Date() : null })
    .where('id', '=', id)
    .execute()
  await record(tx, ctx, c, 'users', id)
  if (!remove) return (await personById(tx, id, c.base)).data
}

export async function writeGroup(tx: Tx, ctx: Context, c: Change) {
  const previous = c.method === 'POST' ? undefined : await groupById(tx, c.id!, c.base)
  if (previous) checkStamp(previous.data.meta.version, c.stamp)
  const group = previous ? await getGroup(tx, ctx, previous.localId) : undefined
  const change = group ? { id: group.id, version: group.version } : undefined
  // Never remove a separately granted, non-directory membership by accident.
  if (group && previous && group.user_ids.length !== previous.data.members.length)
    throw new Problem('CONFLICT')
  if (c.method === 'DELETE') {
    await saveGroup(tx, ctx, { name: 'deleted-' + randomUUID(), user_ids: [], active: false }, change)
    await tx
      .updateTable('scim_groups')
      .set({ ...updated, deleted_at: new Date(), external_id: null })
      .where('id', '=', c.id!)
      .execute()
    await record(tx, ctx, c, 'groups', c.id!)
    return
  }
  const raw = c.method === 'PATCH' ? patchGroup(previous!.data, readScim(scimPatch, c.body)) : c.body
  const input = readScim(scimGroupInput, raw)
  const ids = [...new Set(input.members?.map((m) => m.value.toLowerCase()) ?? [])]
  const people = ids.length
    ? await tx
        .selectFrom('scim_users')
        .select('user_id')
        .where('id', 'in', ids)
        .where('deleted_at', 'is', null)
        .execute()
    : []
  if (people.length !== ids.length) throw new ScimProblem('invalidValue')
  const local = await saveGroup(
    tx,
    ctx,
    { name: input.displayName, user_ids: people.map((p) => p.user_id) },
    change,
  )
  const external_id = input.externalId ?? null
  const row = previous
    ? await tx
        .updateTable('scim_groups')
        .set({ ...updated, external_id })
        .where('id', '=', previous.data.id)
        .returning('id')
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('scim_groups')
        .values({ tenant_id: ctx.tenant_id, group_id: local.id, external_id })
        .returning('id')
        .executeTakeFirstOrThrow()
  await record(tx, ctx, c, 'groups', row.id)
  return (await groupById(tx, row.id, c.base)).data
}
