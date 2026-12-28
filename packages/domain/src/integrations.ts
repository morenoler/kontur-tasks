import { retireExtensions } from './extension-access.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { DB, Tx } from '../../db/src/index.js'
import type { Connection, ConnectionInput } from '../../contracts/src/integrations.js'
import { requireManager, type Context } from './context.js'
import { audit } from './audit.js'
import { invalidateAccess, lockAccess, validateUsers } from './access.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { paging } from './members.js'
import { requireProject } from './permissions.js'

export type ServiceSecrets = { signing_secret: string; access_token?: string; endpoint?: string }
export type IntegrationVault = {
  endpoint: (url: string) => URL
  seal: (tenant: string, connection: string, data: ServiceSecrets) => string
  open: (tenant: string, connection: string, sealed: string) => ServiceSecrets
}
export type IntegrationQuery = { limit?: number; cursor?: string }
export type Service = Selectable<DB['connections']>
export const changedAt = { updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` }

function present(row: Service): Connection {
  return {
    id: row.id,
    version: Number(row.version),
    created_at: row.created_at.toISOString(),
    owner_id: row.owner_id,
    provider: row.provider,
    name: row.name,
    external_account: row.external_account,
    state: row.state,
    scopes: row.scopes,
    project_ids: row.project_scope,
    reader_ids: row.reader_ids,
    endpoint: row.endpoint_origin,
    max_age_minutes: row.max_age_minutes,
    last_sync_at: row.last_sync_at?.toISOString() ?? null,
  }
}
export async function activeConnection(tx: Tx, id: string, scope?: Connection['scopes'][number]) {
  const row = await tx
    .selectFrom('connections')
    .selectAll()
    .where('state', '=', 'ACTIVE')
    .where('id', '=', id)
    .forShare()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (scope && !row.scopes.includes(scope)) throw new Problem('FORBIDDEN')
  return row
}
export function checkScope(conn: Service, projectId: string, reader?: string) {
  if (
    !conn.project_scope.includes(projectId) ||
    (reader && reader !== conn.owner_id && !conn.reader_ids.includes(reader))
  )
    throw new Problem('NOT_FOUND')
}
export async function integrationCredentials(tx: Tx, vault: IntegrationVault, row: Service) {
  if (!row.secret_ref || row.state !== 'ACTIVE') throw new Problem('NOT_FOUND')
  const box = await tx
    .selectFrom('connection_secrets')
    .select('sealed')
    .where('id', '=', row.secret_ref)
    .executeTakeFirst()
  if (!box) throw new Problem('NOT_FOUND')
  return vault.open(row.tenant_id, row.id, box.sealed)
}
export async function listConnections(tx: Tx, ctx: Context, secret: string, query: IntegrationQuery) {
  requireManager(ctx)
  const page = paging(ctx, secret, 'connections', query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('connections')
    .selectAll()
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}
export async function connectionHealth(tx: Tx, ctx: Context, id: string) {
  requireManager(ctx)
  const row = await tx.selectFrom('connections').selectAll().where('id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return present(row)
}
export async function createConnection(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  input: ConnectionInput,
) {
  requireManager(ctx)
  const tenant_id = ctx.tenant_id,
    id = randomUUID(),
    reader_ids = input.reader_ids ?? []
  for (const project of input.project_ids) {
    const grant = await requireProject(tx, ctx, project)
    if (grant.archived_at) throw new Problem('CONFLICT')
  }
  await validateUsers(tx, reader_ids, 'reader_ids')
  const chat = input.provider === 'SLACK' || input.provider === 'TEAMS'
  if (input.scopes.includes('send') && !input.endpoint && !(chat && input.access_token))
    invalid(chat ? 'access_token' : 'endpoint', 'REQUIRED')
  const url = input.endpoint ? vault.endpoint(input.endpoint) : undefined
  const signing_secret =
    input.signing_secret ??
    (input.provider === 'GITLAB'
      ? 'whsec_' + randomBytes(32).toString('base64')
      : randomBytes(32).toString('base64url'))
  if (
    input.provider === 'GITLAB' &&
    signing_secret.startsWith('whsec_') &&
    Buffer.from(signing_secret.slice(6), 'base64').length < 16
  )
    invalid('signing_secret')
  if (
    input.provider === 'TEAMS' &&
    (!/^[\w+/-]+=*$/.test(signing_secret) || Buffer.from(signing_secret, 'base64').length < 16)
  )
    invalid('signing_secret')
  const sealed = vault.seal(tenant_id, id, {
    signing_secret,
    access_token: input.access_token,
    endpoint: url?.href,
  })
  const ref = await tx
    .insertInto('connection_secrets')
    .values({ tenant_id, sealed })
    .returning('id')
    .executeTakeFirstOrThrow()
  const row = await tx
    .insertInto('connections')
    .values({
      tenant_id,
      id,
      owner_id: ctx.user_id,
      name: input.name,
      provider: input.provider,
      external_account: input.external_account,
      scopes: input.scopes,
      max_age_minutes: input.max_age_minutes ?? 1440,
      project_scope: input.project_ids,
      reader_ids,
      endpoint_origin: url?.origin ?? null,
      secret_ref: ref.id,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('external_mappings')
    .values({
      tenant_id,
      connection_id: id,
      external_id: input.external_account,
      kind: 'ACCOUNT',
      local_id: ctx.user_id,
      source_revision: 1,
    })
    .execute()
  await audit(tx, ctx, {
    target_type: 'connection',
    target_id: id,
    action: 'connection.create',
    changes: { provider: row.provider, scopes: row.scopes, project_ids: row.project_scope },
  })
  return { ...present(row), signing_secret }
}

export async function stopDispatches(tx: Tx, target: 'connection_id' | 'subscription_id', id: string) {
  const outgoing = tx.selectFrom('integration_dispatches').select('delivery_id').where(target, '=', id)
  await tx
    .updateTable('deliveries')
    .set({ ...changedAt, state: 'FAILED', error_code: 'SUBSCRIPTION_REVOKED' })
    .where('id', 'in', outgoing)
    .where('state', '=', 'PENDING')
    .execute()
}
export async function revokeConnection(tx: Tx, ctx: Context, id: string, version?: number) {
  requireManager(ctx)
  await lockAccess(tx, ctx)
  const row = await tx
    .selectFrom('connections')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  if (!row.secret_ref) return
  await tx
    .updateTable('connections')
    .set({ ...changedAt, state: 'REVOKED', secret_ref: null })
    .where('id', '=', id)
    .execute()
  await tx.deleteFrom('connection_secrets').where('id', '=', row.secret_ref).execute()
  const disabled = await tx
    .updateTable('webhook_subscriptions')
    .set({ ...changedAt, active: false })
    .where('connection_id', '=', id)
    .where('active', '=', true)
    .returning('extension_id')
    .execute()
  await retireExtensions(
    tx,
    ctx,
    disabled.map((x) => x.extension_id),
  )
  await stopDispatches(tx, 'connection_id', id)
  const pending = tx.selectFrom('provider_deliveries').select('delivery_id').where('connection_id', '=', id)
  await tx
    .updateTable('deliveries')
    .set({ ...changedAt, state: 'FAILED', error_code: 'CONNECTION_REVOKED' })
    .where('id', 'in', pending)
    .where('state', '=', 'PENDING')
    .execute()
  await invalidateAccess(tx, ctx)
  await audit(tx, ctx, { target_type: 'connection', target_id: id, action: 'connection.revoke' })
}

export async function delegatedAccess(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  id: string,
  provider: 'SHEETS' | 'CONFLUENCE',
  projectIds: string[],
) {
  const conn = await activeConnection(tx, id, 'write')
  if (conn.provider !== provider || conn.owner_id !== ctx.user_id) throw new Problem('NOT_FOUND')
  requireManager(ctx)
  const account = await tx
    .selectFrom('external_mappings')
    .select('local_id')
    .where('connection_id', '=', id)
    .where('external_id', '=', conn.external_account)
    .where('kind', '=', 'ACCOUNT')
    .executeTakeFirst()
  if (account?.local_id !== ctx.user_id) throw new Problem('FORBIDDEN')
  for (const projectId of new Set(projectIds)) {
    checkScope(conn, projectId, ctx.user_id)
    if ((await requireProject(tx, ctx, projectId)).archived_at) throw new Problem('CONFLICT')
  }
  const data = await integrationCredentials(tx, vault, conn)
  if (!data.access_token) throw new Problem('FORBIDDEN')
  return { access_token: data.access_token, external_account: conn.external_account }
}
