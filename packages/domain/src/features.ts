import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/features-schema.js'
import {
  moduleCodes,
  presets,
  resources,
  type Feature,
  type FeatureProfile,
  type Resource,
  type ProfileSettings,
  type ProfileInput,
} from '../../contracts/src/features.js'
import { audit } from './audit.js'
import { invalidateAccess, lockAccess } from './access.js'
import { requireManager, type Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { suspendInference } from './ai-lifecycle.js'
import { resetDialogues } from './dialogue-state.js'

type Tenant = Pick<Context, 'tenant_id'>
export async function hasFeature(tx: Tx, tenant: Tenant, feature: Feature) {
  const { rows } = await sql<{
    enabled: boolean
  }>`select public.module_enabled(${tenant.tenant_id}::uuid,${feature}) as enabled`.execute(tx)
  return rows[0]!.enabled === true
}

export async function requireFeature(tx: Tx, tenant: Tenant, feature: Feature) {
  if (!(await hasFeature(tx, tenant, feature))) throw new Problem('FEATURE_DISABLED')
}

// Единый вызов для модулей с собственными квотами. Для пользователей,
// вложений и фоновых заданий тот же механизм запускается триггерами.
export async function changeQuota(
  tx: Tx,
  tenant: Tenant,
  resource: Resource,
  delta: number,
  externalRef: string,
) {
  if (!Number.isSafeInteger(delta) || !delta || !/^[a-zA-Z0-9._:/-]{1,150}$/.test(externalRef))
    invalid('usage')
  try {
    const { rows } = await sql<{
      applied: boolean
    }>`select public.change_quota(${tenant.tenant_id}::uuid,${resource},${delta}::bigint,${'app:' + externalRef}) as applied`.execute(
      tx,
    )
    return rows[0]!.applied
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === 'KQ001') throw new Problem('QUOTA_EXCEEDED')
      if (error.code === 'KQ002') throw new Problem('KEY_REUSED')
      if (error.code === 'KQ003') throw new Problem('CONFLICT')
    }
    throw error
  }
}

export async function getFeatures(tx: Tx, ctx: Tenant): Promise<FeatureProfile> {
  const row = await tx
    .selectFrom('tenant_features')
    .select(['version', 'profile', 'modules'])
    .where('tenant_id', '=', ctx.tenant_id)
    .executeTakeFirst()
  if (!row) return { version: 1, profile: 'SCALE', modules: [...moduleCodes] }
  return { ...row, version: Number(row.version) }
}

export async function profileSettings(tx: Tx, ctx: Context): Promise<ProfileSettings> {
  requireManager(ctx)
  const current = await getFeatures(tx, ctx)
  const limits = { ...presets.SCALE.limits }
  const usage = { ACTIVE_USERS: 0, STORAGE_BYTES: 0, JOBS: 0, AI_REQUESTS: 0 }
  const rows = await tx
    .selectFrom('quota_counters')
    .select(['resource', 'maximum', 'used'])
    .where('tenant_id', '=', ctx.tenant_id)
    .execute()
  for (const row of rows) {
    limits[row.resource] = row.maximum === null ? null : Number(row.maximum)
    usage[row.resource] = Number(row.used)
  }
  return { ...current, limits, usage }
}

export async function updateFeatures(tx: Tx, ctx: Context, input: ProfileInput, version?: number) {
  requireManager(ctx)
  await lockAccess(tx, ctx)
  const before = await getFeatures(tx, ctx)
  checkVersion(before.version, version)
  const { tenant_id } = ctx
  const { profile } = input
  const preset = profile === 'CUSTOM' ? undefined : presets[profile]
  const modules = input.modules ?? preset?.modules
  const limits = input.limits ?? preset?.limits
  if (!modules || !limits) invalid('profile', 'CONFIGURATION_REQUIRED')
  const removed = (module: Feature) => before.modules.includes(module) && !modules.includes(module)
  if (removed('AI')) await suspendInference(tx)
  if (removed('AI') || removed('SERVICE') || removed('FORMS')) await resetDialogues(tx)
  const patch = { profile, modules, version: before.version + 1, updated_at: new Date() }
  const row = await tx
    .insertInto('tenant_features')
    .values({ ...patch, tenant_id })
    .onConflict((c) => c.column('tenant_id').doUpdateSet(patch))
    .returning('id')
    .executeTakeFirstOrThrow()
  // Понижение максимума не меняет потребление. Даже выше нового предела
  // можно освободить ресурс, прочитать данные и повторить подтверждённый ключ.
  await tx
    .insertInto('quota_counters')
    .values(resources.map((resource) => ({ tenant_id, resource, maximum: limits[resource] })))
    .onConflict((c) =>
      c.columns(['tenant_id', 'resource']).doUpdateSet((eb) => ({
        maximum: eb.ref('excluded.maximum'),
        updated_at: sql<Date>`clock_timestamp()`,
        version: sql<string>`quota_counters.version+1`,
      })),
    )
    .execute()
  await invalidateAccess(tx, ctx)
  await audit(tx, ctx, {
    action: 'features.updated',
    target_type: 'tenant_features',
    target_id: row.id,
    changes: { previous: before.profile, profile, modules, limits, version: patch.version },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'tenant_features',
    aggregate_id: row.id,
    aggregate_version: patch.version,
    event_type: 'features.updated',
    correlation_id: ctx.trace_id,
    payload: { profile },
  })
  return profileSettings(tx, ctx)
}
