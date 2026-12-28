import { sql, type Selectable } from 'kysely'
import type {} from '../../db/src/integrations-schema.js'
import type { Tx, DB } from '../../db/src/index.js'
import type { ExternalUser, MappingInput, ServiceOption } from '../../contracts/src/provider-actions.js'
import {
  activeConnection,
  changedAt,
  checkScope,
  integrationCredentials,
  type IntegrationQuery,
  type IntegrationVault,
  type Service,
} from './integrations.js'
import { activeContext, requireManager, type Context } from './context.js'
import { requireProject } from './permissions.js'
import { lockAccess, invalidateAccess, validateUsers } from './access.js'
import { checkVersion, Problem } from './errors.js'
import { audit } from './audit.js'
import { paging } from './members.js'

export function isChat(provider: Service['provider']): provider is 'SLACK' | 'TEAMS' {
  return provider === 'SLACK' || provider === 'TEAMS'
}

// A linked service must retain the original account grant and an active
// administrator with access to the project. Apply this before pagination.
export function activeService(ctx: Context, project: ReturnType<typeof sql>) {
  return sql<boolean>`c.tenant_id=${ctx.tenant_id}::uuid AND c.state='ACTIVE' AND ${project}=ANY(c.project_scope)
 AND EXISTS (SELECT 1 FROM public.external_mappings a WHERE a.tenant_id=c.tenant_id AND a.connection_id=c.id AND a.kind='ACCOUNT' AND a.external_id=c.external_account AND a.local_id=c.owner_id)
 AND EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
 JOIN public.project_access p ON p.tenant_id=m.tenant_id AND p.user_id=m.user_id
 WHERE p.project_id=${project} AND m.tenant_id=c.tenant_id AND m.user_id=c.owner_id AND m.state='ACTIVE' AND u.state='ACTIVE' AND m.role IN ('owner','admin'))`
}

function mapped(ctx: Context) {
  return sql<boolean>`c.provider IN ('SLACK','TEAMS') AND EXISTS (SELECT 1 FROM public.external_mappings a
 WHERE a.tenant_id=c.tenant_id AND a.connection_id=c.id AND a.kind='USER' AND a.local_id=${ctx.user_id}::uuid)`
}
export function serviceReader(ctx: Context) {
  return sql<boolean>`c.owner_id=${ctx.user_id}::uuid OR ${ctx.user_id}::uuid=ANY(c.reader_ids) OR (${mapped(ctx)})`
}
export async function assertServiceOwner(tx: Tx, ctx: Context, c: Service, projectId: string) {
  checkScope(c, projectId)
  const owner = await activeContext(tx, {
    tenant_id: ctx.tenant_id,
    user_id: c.owner_id,
    trace_id: ctx.trace_id,
  })
  requireManager(owner)
  if ((await requireProject(tx, owner, projectId)).archived_at) throw new Problem('CONFLICT')
  const account = await tx
    .selectFrom('external_mappings')
    .select('local_id')
    .where('kind', '=', 'ACCOUNT')
    .where('connection_id', '=', c.id)
    .where('external_id', '=', c.external_account)
    .executeTakeFirst()
  if (account?.local_id !== c.owner_id) throw new Problem('FORBIDDEN')
  return owner
}

export async function listServices(
  tx: Tx,
  ctx: Context,
  vault: IntegrationVault,
  secret: string,
  projectId: string,
  query: IntegrationQuery,
) {
  const project = await requireProject(tx, ctx, projectId)
  const page = paging(ctx, secret, 'service-options:' + projectId, query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('connections as c')
    .selectAll('c')
    .select(mapped(ctx).as('mapped'))
    .where('c.provider', 'in', ['SLACK', 'TEAMS', 'CONFLUENCE', 'SHEETS'])
    .where(activeService(ctx, sql`${projectId}::uuid`))
    .where(sql<boolean>`(${serviceReader(ctx)})`)
    .where(sql<boolean>`(c.provider<>'SHEETS' OR c.owner_id=${ctx.user_id}::uuid)`)
    .$if(!!after, (q) => q.where('c.id', '>', after!))
    .orderBy('c.id')
    .limit(page.size + 1)
    .execute()
  const options: ServiceOption[] = []
  for (const c of rows) {
    if (c.provider !== 'CONFLUENCE' && c.provider !== 'SHEETS' && !isChat(c.provider)) continue
    const can_link =
      c.provider === 'CONFLUENCE' && c.scopes.includes('read') && project.permissions.includes('issue.link')
    const send =
      isChat(c.provider) &&
      c.scopes.includes('send') &&
      (c.owner_id === ctx.user_id || c.mapped) &&
      project.permissions.includes('comment.shared')
    const write =
      !isChat(c.provider) && c.scopes.includes('write') && c.owner_id === ctx.user_id && !project.archived_at
    const authorized = !!((send || write) && (await integrationCredentials(tx, vault, c)).access_token)
    options.push({
      id: c.id,
      name: c.name,
      provider: c.provider,
      can_link,
      can_notify: send && authorized,
      can_write: write && authorized,
    })
  }
  return page.finish(options, (row) => row.id)
}
function present(row: Selectable<DB['external_mappings']>): ExternalUser {
  return {
    id: row.id,
    user_id: row.local_id,
    external_id: row.external_id,
    source_revision: Number(row.source_revision),
    version: Number(row.version),
  }
}
async function chatService(tx: Tx, ctx: Context, id: string) {
  requireManager(ctx)
  const row = await activeConnection(tx, id)
  if (!isChat(row.provider)) throw new Problem('NOT_FOUND')
}
export async function listMappings(
  tx: Tx,
  ctx: Context,
  secret: string,
  id: string,
  query: IntegrationQuery,
) {
  await chatService(tx, ctx, id)
  const page = paging(ctx, secret, 'mapping:' + id, query),
    after = page.position<string>()
  const rows = await tx
    .selectFrom('external_mappings')
    .selectAll()
    .where('connection_id', '=', id)
    .where('kind', '=', 'USER')
    .$if(!!after, (q) => q.where('id', '>', after!))
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(rows.map(present), (row) => row.id)
}

export async function mapUser(tx: Tx, ctx: Context, id: string, input: MappingInput) {
  await lockAccess(tx, ctx)
  await chatService(tx, ctx, id)
  await validateUsers(tx, [input.user_id], 'user_id')
  const current = await tx
    .selectFrom('external_mappings')
    .selectAll()
    .where('kind', '=', 'USER')
    .where('connection_id', '=', id)
    .where('external_id', '=', input.external_id)
    .forUpdate()
    .executeTakeFirst()
  if (current && Number(current.source_revision) >= input.source_revision) {
    if (current.local_id === input.user_id && Number(current.source_revision) === input.source_revision)
      return present(current)
    throw new Problem('CONFLICT')
  }
  const values = { local_id: input.user_id, source_revision: input.source_revision }
  const saved = current
    ? await tx
        .updateTable('external_mappings')
        .set({ ...changedAt, ...values })
        .where('id', '=', current.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('external_mappings')
        .values({
          ...values,
          tenant_id: ctx.tenant_id,
          kind: 'USER',
          connection_id: id,
          external_id: input.external_id,
        })
        .returningAll()
        .executeTakeFirstOrThrow()
  await invalidateAccess(tx, ctx)
  await audit(tx, ctx, {
    target_type: 'external_mapping',
    target_id: saved.id,
    action: 'mapping.save',
    changes: { connection_id: id, user_id: input.user_id, source_revision: input.source_revision },
  })
  return present(saved)
}
export async function removeMapping(tx: Tx, ctx: Context, id: string, mappingId: string, version?: number) {
  await lockAccess(tx, ctx)
  await chatService(tx, ctx, id)
  const row = await tx
    .selectFrom('external_mappings')
    .select('version')
    .where('kind', '=', 'USER')
    .where('connection_id', '=', id)
    .where('id', '=', mappingId)
    .forUpdate()
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  checkVersion(row.version, version)
  await tx.deleteFrom('external_mappings').where('id', '=', mappingId).execute()
  await invalidateAccess(tx, ctx)
  await audit(tx, ctx, {
    target_type: 'external_mapping',
    target_id: mappingId,
    action: 'mapping.remove',
    changes: { connection_id: id },
  })
}
