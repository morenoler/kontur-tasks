import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { SandboxTransfer } from '../../db/src/sandbox-schema.js'
import {
  sandboxInput,
  type SandboxInput,
  type SandboxPublished,
  type SandboxPreview,
} from '../../contracts/src/sandbox.js'
import type { Context } from './context.js'
import { requireManager } from './context.js'
import { lockAccess } from './access.js'
import { audit } from './audit.js'
import { checkVersion, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { busyProject } from './job-store.js'
import { publishPolicy } from './policy.js'
import { editProject } from './projects.js'
import { beginDraft, editGraph, checkDraft } from './workflow-drafts.js'
import { publish } from './workflow-publish.js'
import { validateGraph } from './workflow-validation.js'
import {
  buildTransfer,
  configurationAccess,
  portableConfiguration,
  targetConfiguration,
  type SandboxRuntime,
  type Configuration,
} from './sandbox-model.js'

export async function exportConfiguration(tx: Tx, ctx: Context, id: string, runtime: SandboxRuntime) {
  await lockAccess(tx, ctx)
  const target = await targetConfiguration(tx, ctx, id)
  const packet = portableConfiguration(target, runtime)
  await audit(tx, ctx, {
    target_type: 'project',
    target_id: id,
    action: 'sandbox.exported',
    changes: {
      format: packet.format,
      workflow_revision: target.scope.revision,
      policy_version: target.policy.version,
    },
  })
  return packet
}

// Проверка штатным механизмом публикации учитывает все локальные привязки,
// включая явные запреты. Внутренние изменения, аудит и outbox откатываются
// до сохранения самого плана, независимо от результата проверки.
async function validateTransfer(
  tx: Tx,
  ctx: Context,
  target: Configuration,
  input: SandboxInput,
  runtime: SandboxRuntime,
) {
  const built = buildTransfer(target, input, runtime)
  const { result, draft, policy } = built
  if (result.errors.length) return built
  const report = await validateGraph(tx, ctx, target.scope, draft)
  result.errors.push(...report.errors)
  result.missing = report.missing
  if (result.changes.roles) {
    await sql`SAVEPOINT sandbox_policy_check`.execute(tx)
    try {
      await publishPolicy(tx, ctx, target.project.id, target.policy.version, policy)
    } catch (error) {
      if (!(error instanceof Problem) || ![403, 409, 422].includes(error.status)) throw error
      result.errors.push({ field: 'grants', code: error.status === 422 ? 'INVALID_POLICY' : 'AUTHOR_ACCESS' })
    } finally {
      await sql`ROLLBACK TO SAVEPOINT sandbox_policy_check`.execute(tx)
      await sql`RELEASE SAVEPOINT sandbox_policy_check`.execute(tx)
    }
  }
  return built
}

export async function previewTransfer(
  tx: Tx,
  ctx: Context,
  proposal: SandboxInput,
  runtime: SandboxRuntime,
): Promise<SandboxPreview> {
  await lockAccess(tx, ctx)
  const input = sandboxInput.parse(proposal)
  const target = await targetConfiguration(tx, ctx, input.project_id)
  const { result } = await validateTransfer(tx, ctx, target, input, runtime)
  const valid = !result.errors.length && !result.missing.length
  await tx
    .deleteFrom('sandbox_transfers')
    .where('expires_at', '<', sql<Date>`clock_timestamp()-interval '1 day'`)
    .execute()
  const plan = await tx
    .insertInto('sandbox_transfers')
    .values({
      tenant_id: ctx.tenant_id,
      author_id: ctx.user_id,
      project_id: target.project.id,
      project_version: target.project.version,
      policy_version: String(target.policy.version),
      base_id: target.scope.base_id,
      input,
      valid,
    })
    .returning(['id', 'version', 'project_id', 'expires_at'])
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    target_type: 'sandbox_transfer',
    target_id: plan.id,
    action: 'sandbox.previewed',
    changes: { project_id: plan.project_id, valid, format: input.package.format },
  })
  return {
    ...result,
    id: plan.id,
    project_id: plan.project_id,
    version: Number(plan.version),
    expires_at: plan.expires_at.toISOString(),
    valid,
  }
}

export async function transferAccess(tx: Tx, ctx: Context, id: string, lock = false) {
  requireManager(ctx)
  const query = tx
    .selectFrom('sandbox_transfers')
    .where('id', '=', id)
    .where('author_id', '=', ctx.user_id)
    .selectAll()
  const plan = await (lock ? query.forUpdate() : query).executeTakeFirst()
  if (!plan) throw new Problem('NOT_FOUND')
  await configurationAccess(tx, ctx, plan.project_id)
  return plan
}

function checkTarget(plan: SandboxTransfer, target: Configuration) {
  if (
    plan.base_id !== target.scope.base_id ||
    plan.project_version !== target.project.version ||
    Number(plan.policy_version) !== target.policy.version
  )
    throw new Problem('STALE_VERSION')
}

export async function publishTransfer(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number | undefined,
  confirm: boolean,
  runtime: SandboxRuntime,
): Promise<SandboxPublished> {
  if (!confirm) throw new Problem('VALIDATION_ERROR')
  await lockAccess(tx, ctx)
  const plan = await transferAccess(tx, ctx, id, true)
  checkVersion(plan.version, version)
  if (plan.published_at || !plan.valid) throw new Problem('CONFLICT')
  const target = await targetConfiguration(tx, ctx, plan.project_id)
  checkTarget(plan, target)
  const input = sandboxInput.parse(plan.input)
  const { result, draft, policy } = await validateTransfer(tx, ctx, target, input, runtime)
  if (result.errors.length || result.missing.length) throw new Problem('CONFLICT')
  // Подтверждение, переключение процесса, вкладки и права фиксируются
  // одной транзакцией. Сбой на любом шаге оставляет исходную конфигурацию.
  const changed = await tx
    .updateTable('sandbox_transfers')
    .where('id', '=', plan.id)
    .where('expires_at', '>', sql<Date>`statement_timestamp()`)
    .set({
      version: 2,
      published_at: sql<Date>`statement_timestamp()`,
      updated_at: sql<Date>`statement_timestamp()`,
    })
    .returning('version')
    .executeTakeFirst()
  if (!changed) throw new Problem('LINK_EXPIRED')
  let workflow_revision = target.scope.revision
  let policy_version = target.policy.version
  const { project_id } = plan
  if (result.changes.navigation)
    await editProject(tx, ctx, project_id, Number(plan.project_version), {
      navigation: input.package.navigation,
    })
  if (result.changes.workflow) {
    await busyProject(tx, target.scope.targets, 'publish')
    const created = await beginDraft(tx, ctx, target.scope.id, target.scope.local_only ? { project_id } : {})
    const saved = await editGraph(tx, ctx, created.id, created.version, {
      graph: draft.graph,
      replacements: draft.replacements,
    })
    const { s, d, report } = await checkDraft(tx, ctx, saved.id, saved.version)
    if (!report.valid) throw new Problem('CONFLICT')
    workflow_revision = (await publish(tx, ctx, s, d)).revision
  }
  if (result.changes.roles)
    policy_version = (await publishPolicy(tx, ctx, project_id, target.policy.version, policy)).version
  const current = await tx
    .selectFrom('projects')
    .where('id', '=', project_id)
    .select('version')
    .executeTakeFirstOrThrow()
  const data = {
    id: plan.id,
    version: Number(changed.version),
    project_id,
    project_version: Number(current.version),
    policy_version,
    workflow_revision,
  }
  await audit(tx, ctx, {
    target_type: 'sandbox_transfer',
    target_id: plan.id,
    action: 'sandbox.published',
    changes: data,
  })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'sandbox_transfer',
    aggregate_id: plan.id,
    aggregate_version: changed.version,
    event_type: 'sandbox.published',
    correlation_id: ctx.trace_id,
    payload: data,
  })
  return data
}
