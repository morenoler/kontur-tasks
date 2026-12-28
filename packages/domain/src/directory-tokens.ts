import { randomBytes } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/federation-schema.js'
import { withTenant, type Db, type Tx } from '../../db/src/index.js'
import type { DirectoryGrant, DirectoryScope } from '../../contracts/src/federation.js'
import { activeContext, requireManager, type Context } from './context.js'
import { audit } from './audit.js'
import { checkVersion, Problem } from './errors.js'
import { lockAccess } from './access.js'
import { DAY, digest } from './session.js'
import { requireFeature } from './features.js'
import { consumeLimit } from './rate-limits.js'

const fields = [
  'id',
  'name',
  'version',
  'owner_id',
  'scopes',
  'created_at',
  'expires_at',
  'revoked_at',
] as const
const now = sql<Date>`clock_timestamp()`
function present(row: {
  id: string
  name: string
  owner_id: string
  version: string
  scopes: string[]
  created_at: Date
  expires_at: Date
  revoked_at: Date | null
}) {
  return {
    ...row,
    scopes: row.scopes as DirectoryScope[],
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    expires_at: row.expires_at.toISOString(),
    revoked_at: row.revoked_at?.toISOString() ?? null,
  }
}
export async function directoryInfo(tx: Tx, ctx: Context) {
  requireManager(ctx)
  const tokens = await tx
    .selectFrom('directory_tokens')
    .select(fields)
    .orderBy(sql<boolean>`revoked_at is null and expires_at>now()`, 'desc')
    .orderBy('created_at', 'desc')
    .limit(200)
    .execute()
  const users = await tx
    .selectFrom('scim_users')
    .select(tx.fn.countAll().as('count'))
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow()
  const groups = await tx
    .selectFrom('scim_groups')
    .select(tx.fn.countAll().as('count'))
    .where('deleted_at', 'is', null)
    .executeTakeFirstOrThrow()
  return { tokens: tokens.map(present), users: Number(users.count), groups: Number(groups.count) }
}
export async function grantDirectory(tx: Tx, ctx: Context, input: DirectoryGrant) {
  requireManager(ctx)
  await lockAccess(tx, ctx)
  const active = await tx
    .selectFrom('directory_tokens')
    .select('id')
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', now)
    .limit(100)
    .execute()
  if (active.length >= 100) throw new Problem('QUOTA_EXCEEDED')
  const token = 'kt_scim_' + randomBytes(32).toString('base64url')
  const row = await tx
    .insertInto('directory_tokens')
    .values({
      tenant_id: ctx.tenant_id,
      owner_id: ctx.user_id,
      digest: digest(token),
      name: input.name,
      scopes: input.scopes,
      expires_at: new Date(Date.now() + input.expires_in_days * DAY),
    })
    .returning(fields)
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    target_type: 'directory_token',
    target_id: row.id,
    action: 'directory.created',
    changes: { scopes: input.scopes, expires_at: row.expires_at.toISOString() },
  })
  return { ...present(row), token }
}
export async function revokeDirectory(tx: Tx, ctx: Context, id: string, version: number) {
  requireManager(ctx)
  const row = await tx
    .selectFrom('directory_tokens')
    .select(['version', 'revoked_at'])
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  if (row.revoked_at) return
  await tx
    .updateTable('directory_tokens')
    .set({ revoked_at: now, version: version + 1 })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, { target_type: 'directory_token', target_id: id, action: 'directory.revoked' })
}

export async function inDirectory<T>(
  db: Db,
  tenant_id: string,
  trace_id: string,
  header: string | undefined,
  scope: DirectoryScope | undefined,
  handle: (tx: Tx, ctx: Context, tokenId: string) => Promise<T>,
) {
  const value = /^Bearer (kt_scim_[a-zA-Z0-9_-]{43})$/i.exec(header ?? '')?.[1]
  if (!value) throw new Problem('UNAUTHENTICATED')
  const hash = digest(value)
  function findToken(tx: Tx) {
    return tx
      .selectFrom('directory_tokens')
      .select(['id', 'owner_id', 'scopes'])
      .where('tenant_id', '=', tenant_id)
      .where('digest', '=', hash)
      .where('revoked_at', 'is', null)
      .where('expires_at', '>', now)
  }
  const lookup = await withTenant(db, tenant_id, (tx) => findToken(tx).executeTakeFirst())
  if (!lookup) throw new Problem('UNAUTHENTICATED')
  const subject = { user_id: lookup.owner_id, tenant_id, trace_id }
  const write = scope?.endsWith('.write') === true
  await consumeLimit(db, subject, write ? 'write' : 'read')
  return withTenant(db, tenant_id, async (tx) => {
    // Lock the organisation before the credential, matching the order used
    // when a manager loses their role or an administrator disables IDENTITY.
    const owner = await activeContext(tx, subject)
    requireManager(owner)
    if (write) await lockAccess(tx, owner)
    const key = await findToken(tx).forShare().executeTakeFirst()
    if (!key || key.id !== lookup.id) throw new Problem('UNAUTHENTICATED')
    await requireFeature(tx, owner, 'IDENTITY')
    if (scope && !key.scopes.includes(scope)) throw new Problem('FORBIDDEN')
    return handle(tx, owner, key.id)
  })
}
