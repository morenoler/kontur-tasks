import { authorizeAssetToken } from './asset-sources.js'
import { requireFeature } from './features.js'
import { authorizeExtensionToken } from './extension-access.js'
import { randomBytes } from 'node:crypto'
import { sql } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import { withTenant, type Db, type Tx } from '../../db/src/index.js'
import type { Token, TokenInput } from '../../contracts/src/integrations.js'
import { acceptsPersonalToken, personalScope } from '../../contracts/src/integration-auth.js'
import type { Operation } from '../../contracts/src/base.js'
import { paging } from './members.js'
import { digest, type SignedIn } from './session.js'
import { audit } from './audit.js'
import { checkVersion, invalid, Problem } from './errors.js'
import type { Context } from './context.js'

type Query = { limit?: number; cursor?: string }
const now = sql<Date>`clock_timestamp()`
function present(row: {
  id: string
  name: string
  extension_id: string | null
  asset_source_id: string | null
  scopes: Token['scopes']
  created_at: Date
  expires_at: Date
  revoked_at: Date | null
  version: string
}): Token {
  return {
    id: row.id,
    ...(row.extension_id ? { extension_id: row.extension_id } : {}),
    ...(row.asset_source_id ? { asset_source_id: row.asset_source_id } : {}),
    name: row.name,
    scopes: row.scopes,
    expires_at: row.expires_at.toISOString(),
    created_at: row.created_at.toISOString(),
    version: Number(row.version),
    revoked_at: row.revoked_at?.toISOString() ?? null,
  }
}
export async function listTokens(tx: Tx, ctx: Context, secret: string, query: Query) {
  const page = paging(ctx, secret, 'tokens', query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('personal_tokens')
    .select([
      'id',
      'extension_id',
      'asset_source_id',
      'name',
      'scopes',
      'expires_at',
      'revoked_at',
      'created_at',
      'version',
    ])
    .where('user_id', '=', ctx.user_id)
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}
export async function issueToken(tx: Tx, ctx: Context, input: TokenInput) {
  if (input.asset_source_id || input.scopes.includes('assets')) {
    if (
      !input.asset_source_id ||
      input.extension_id ||
      input.scopes.length !== 1 ||
      input.scopes[0] !== 'assets'
    )
      invalid('scopes', 'INVALID_SCOPE')
    await authorizeAssetToken(tx, ctx, input.asset_source_id)
  }
  if (input.scopes.includes('deploy')) await requireFeature(tx, ctx, 'SERVICE')
  if (input.extension_id) await authorizeExtensionToken(tx, ctx, input.extension_id, input.scopes)
  const expires_at = new Date(input.expires_at)
  if (!Number.isFinite(expires_at.getTime()) || expires_at.getTime() <= Date.now())
    invalid('expires_at', 'EXPIRED')
  const token = 'kt_pat_' + randomBytes(32).toString('base64url')
  const row = await tx
    .insertInto('personal_tokens')
    .values({
      tenant_id: ctx.tenant_id,
      user_id: ctx.user_id,
      name: input.name,
      scopes: input.scopes,
      expires_at,
      digest: digest(token),
      extension_id: input.extension_id ?? null,
      asset_source_id: input.asset_source_id ?? null,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    target_type: 'personal_token',
    target_id: row.id,
    action: 'token.create',
    changes: { scopes: input.scopes, expires_at: input.expires_at },
  })
  return { ...present(row), token }
}
export async function revokeToken(tx: Tx, ctx: Context, id: string, version?: number) {
  const row = await tx
    .selectFrom('personal_tokens')
    .select(['id', 'version', 'revoked_at'])
    .where('id', '=', id)
    .where('user_id', '=', ctx.user_id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  if (row.revoked_at) return
  await tx
    .updateTable('personal_tokens')
    .set({ revoked_at: now, updated_at: now, version: sql<string>`version+1` })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, { target_type: 'personal_token', target_id: id, action: 'token.revoke' })
}

function activeTokens(tx: Tx) {
  return tx
    .selectFrom('personal_tokens as k')
    .innerJoin('memberships as m', 'm.user_id', 'k.user_id')
    .innerJoin('users as u', 'u.id', 'k.user_id')
    .innerJoin('tenants as t', 't.id', 'k.tenant_id')
    .select(['k.id', 'k.user_id', 'k.scopes', 'k.extension_id'])
    .whereRef('m.tenant_id', '=', 'k.tenant_id')
    .where('t.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .where('m.state', '=', 'ACTIVE')
    .where('m.role', '!=', 'customer')
    .where('k.revoked_at', 'is', null)
    .where('k.expires_at', '>', now)
}
export async function personalIdentity(
  db: Db,
  op: Operation,
  tenant: string | undefined,
  authorization: string,
): Promise<SignedIn> {
  const input = /^Bearer (kt_pat_[A-Za-z0-9_-]{43})$/.exec(authorization)
  if (!input || !tenant) throw new Problem('UNAUTHENTICATED')
  if (!acceptsPersonalToken(op)) throw new Problem('FORBIDDEN')
  const found = await withTenant(db, tenant, (tx) =>
    activeTokens(tx).where('k.digest', '=', digest(input[1]!)).executeTakeFirst(),
  )
  if (!found) throw new Problem('UNAUTHENTICATED')
  if (!found.scopes.includes(personalScope(op)) || !!found.extension_id !== (op.id === 'extension.command'))
    throw new Problem('FORBIDDEN')
  // This reference can only enter tenant-scoped operations from the catalogue.
  return { user_id: found.user_id, session_id: found.id, csrf_token: '' }
}
export async function holdPersonalToken(tx: Tx, user: SignedIn, op: Operation) {
  const found = await activeTokens(tx)
    .where('k.id', '=', user.session_id)
    .where('k.user_id', '=', user.user_id)
    .forShare('k')
    .executeTakeFirst()
  if (
    !found ||
    !found.scopes.includes(personalScope(op)) ||
    !!found.extension_id !== (op.id === 'extension.command')
  )
    throw new Problem('UNAUTHENTICATED')
}
