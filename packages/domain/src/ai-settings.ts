import type {} from '../../db/src/ai-schema.js'
import type { Tx } from '../../db/src/index.js'
import {
  providerPolicy,
  type AiPolicy,
  type AiOptions,
  type AiSettings,
  type AiSettingsInput,
} from '../../contracts/src/ai-settings.js'
import { accessEvent, lockAccess } from './access.js'
import { type Context, requireManager } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { hasFeature, requireFeature } from './features.js'
import { permissionsFor, projectVisible } from './permissions.js'
import { permittedCommands } from './ai-commands.js'
import { resetPending } from './ai-lifecycle.js'
import { internalMember } from './teams.js'

export type AiRuntime = { models: AiSettings['models']; deployment: string | null }
type Tenant = Pick<Context, 'tenant_id'>
export type ActivePolicy = { settings_id: string; version: number; policy: AiPolicy }
async function stored(tx: Tx, ctx: Tenant) {
  return tx.selectFrom('ai_settings').selectAll().where('tenant_id', '=', ctx.tenant_id).executeTakeFirst()
}
type Stored = NonNullable<Awaited<ReturnType<typeof stored>>>
function connected(runtime: AiRuntime, policy: Pick<AiPolicy, 'provider' | 'model'>) {
  return (
    runtime.deployment !== null &&
    runtime.models.some((m) => m.provider === policy.provider && m.model === policy.model)
  )
}
async function available(tx: Tx, ctx: Tenant, runtime: AiRuntime, row: Stored | undefined) {
  return (
    !!row?.enabled &&
    !!row.policy &&
    runtime.deployment === row.deployment &&
    connected(runtime, row.policy) &&
    (await hasFeature(tx, ctx, 'AI'))
  )
}
async function scope(tx: Tx, row: Stored): Promise<AiPolicy> {
  const projects = await tx
    .selectFrom('ai_projects')
    .select('project_id')
    .where('settings_id', '=', row.id)
    .orderBy('project_id')
    .execute()
  return { ...providerPolicy.parse(row.policy), project_ids: projects.map((p) => p.project_id) }
}
export async function activePolicy(
  tx: Tx,
  ctx: Tenant,
  runtime: AiRuntime,
): Promise<ActivePolicy | undefined> {
  const row = await stored(tx, ctx)
  if (!row || !(await available(tx, ctx, runtime, row))) return
  return { settings_id: row.id, version: Number(row.version), policy: await scope(tx, row) }
}
export async function requireAi(tx: Tx, ctx: Tenant, runtime: AiRuntime) {
  const policy = await activePolicy(tx, ctx, runtime)
  if (!policy) throw new Problem('FEATURE_DISABLED')
  return policy
}
async function allVisible(tx: Tx, ctx: Context, ids: string[], active: boolean) {
  if (!ids.length) return false
  const projects = await tx
    .selectFrom('projects as p')
    .select('p.id')
    .where('p.id', 'in', ids)
    .where(projectVisible(ctx, 'p', active))
    .execute()
  return projects.length === ids.length
}
export async function readAiSettings(tx: Tx, ctx: Context, runtime: AiRuntime): Promise<AiSettings> {
  requireManager(ctx)
  const row = await stored(tx, ctx)
  const policy = row?.policy ? await scope(tx, row) : null
  return {
    version: Number(row?.version ?? 1),
    enabled: row?.enabled ?? false,
    available: await available(tx, ctx, runtime, row),
    models: runtime.models,
    policy: policy && (await allVisible(tx, ctx, policy.project_ids, false)) ? policy : null,
  }
}
export async function updateAiSettings(
  tx: Tx,
  ctx: Context,
  runtime: AiRuntime,
  input: AiSettingsInput,
  version?: number,
) {
  requireManager(ctx)
  await lockAccess(tx, ctx)
  const before = await stored(tx, ctx)
  checkVersion(before?.version ?? 1, version)
  let policy = before?.policy ?? null,
    deployment = before?.deployment ?? null
  let ids: string[] = []
  if (input.enabled) {
    await requireFeature(tx, ctx, 'AI')
    if (!connected(runtime, input.policy)) invalid('policy.model', 'UNAVAILABLE')
    const { project_ids, ...selected } = input.policy
    if (!(await allVisible(tx, ctx, project_ids, true))) invalid('policy.project_ids', 'INVALID_PROJECT')
    ids = project_ids
    policy = selected
    deployment = runtime.deployment
  }
  const values = {
    version: version! + 1,
    updated_by: ctx.user_id,
    enabled: input.enabled,
    deployment,
    policy,
    updated_at: new Date(),
  }
  const updated = await tx
    .insertInto('ai_settings')
    .values({ ...values, tenant_id: ctx.tenant_id })
    .onConflict((c) => c.column('tenant_id').doUpdateSet(values))
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  if (input.enabled) {
    await tx.deleteFrom('ai_projects').where('settings_id', '=', updated.id).execute()
    await tx
      .insertInto('ai_projects')
      .values(ids.map((project_id) => ({ tenant_id: ctx.tenant_id, settings_id: updated.id, project_id })))
      .execute()
  }
  if (before) await resetPending(tx, input.enabled ? input.policy.retention_hours : undefined)
  await accessEvent(tx, ctx, 'ai_policy', updated, {
    enabled: input.enabled,
    projects: ids.length,
    allow_restricted: input.enabled && input.policy.allow_restricted,
  })
  return readAiSettings(tx, ctx, runtime)
}

export async function aiProjects(tx: Tx, ctx: Context, policy: AiPolicy) {
  internalMember(ctx)
  if (!policy.project_ids.length) return []
  const rows = await tx
    .selectFrom('projects as p')
    .innerJoin('project_access as pm', 'pm.project_id', 'p.id')
    .where('pm.user_id', '=', ctx.user_id)
    .where('pm.role', '!=', 'guest')
    .where('p.id', 'in', policy.project_ids)
    .where('p.archived_at', 'is', null)
    .select(['p.id', 'p.key', 'p.name', 'p.kind', 'pm.role', 'pm.allows', 'pm.denies'])
    .orderBy('p.key')
    .execute()
  return rows.map(({ id, key, name, kind, ...grant }) => ({
    id,
    key,
    name,
    commands: permittedCommands(policy, kind, permissionsFor(grant)),
    can_share_restricted: policy.allow_restricted && permissionsFor(grant).includes('ai.restricted'),
  }))
}

export async function aiOptions(tx: Tx, ctx: Context, runtime: AiRuntime): Promise<AiOptions> {
  internalMember(ctx)
  const current = await activePolicy(tx, ctx, runtime)
  const projects = current ? await aiProjects(tx, ctx, current.policy) : []
  if (!current || !projects.length)
    return { available: false, projects: [], field_types: [], allowed_actions: [] }
  const { field_types, allowed_actions, max_actions, model } = current.policy
  return { available: true, projects, field_types, allowed_actions, max_actions, model }
}
