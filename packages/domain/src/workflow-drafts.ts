import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { CreateDraft, EditDraft } from '../../contracts/src/workflows.js'
import type { Context } from './context.js'
import { lockAccess } from './access.js'
import { audit } from './audit.js'
import { checkVersion, Problem } from './errors.js'
import { readDraft, schemeScope, sourceGraph } from './workflow-model.js'
import { validateGraph } from './workflow-validation.js'
import { publish } from './workflow-publish.js'
import { busyProject, draftAvailable, enqueue } from './job-store.js'

export async function beginDraft(tx: Tx, ctx: Context, scheme_id: string, input: CreateDraft) {
  await lockAccess(tx, ctx)
  const scope = await schemeScope(tx, ctx, scheme_id, input.project_id)
  const graph = await sourceGraph(tx, ctx, scope, input.revision, input.template)
  const row = await tx
    .insertInto('workflow_drafts')
    .values({
      tenant_id: ctx.tenant_id,
      author_id: ctx.user_id,
      base_id: scope.base_id,
      project_id: input.project_id ?? null,
      graph,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await audit(tx, ctx, {
    action: 'workflow.draft_created',
    target_type: 'workflow_draft',
    target_id: row.id,
    changes: { scheme_id, base_revision: scope.revision, ...input },
  })
  return readDraft(tx, ctx, row.id)
}

export async function editGraph(tx: Tx, ctx: Context, id: string, version: number, input: EditDraft | null) {
  await lockAccess(tx, ctx)
  const d = await readDraft(tx, ctx, id, true)
  if (d.state !== 'DRAFT') throw new Problem('CONFLICT')
  await draftAvailable(tx, d.id)
  checkVersion(d.version, version)
  const s = await schemeScope(tx, ctx, d.scheme_id, d.project_id)
  if (input && d.base_revision !== s.revision) throw new Problem('WORKFLOW_CHANGED')
  await tx
    .updateTable('workflow_drafts')
    .set({
      version: sql<string>`version+1`,
      updated_at: sql<Date>`clock_timestamp()`,
      ...(input?.graph && { graph: input.graph }),
      ...(input?.replacements && { replacements: JSON.stringify(input.replacements) }),
      ...(!input && { state: 'DISCARDED' as const }),
    })
    .where('id', '=', id)
    .execute()
  await audit(tx, ctx, {
    action: input ? 'workflow.draft_saved' : 'workflow.draft_discarded',
    target_type: 'workflow_draft',
    target_id: id,
    changes: { version: version + 1 },
  })
  return readDraft(tx, ctx, id)
}

export async function checkDraft(tx: Tx, ctx: Context, id: string, version?: number) {
  if (version !== undefined) await lockAccess(tx, ctx)
  else
    await tx
      .selectFrom('tenants')
      .select('id')
      .where('id', '=', ctx.tenant_id)
      .forShare()
      .executeTakeFirstOrThrow()
  const d = await readDraft(tx, ctx, id, version !== undefined)
  const s = await schemeScope(tx, ctx, d.scheme_id, d.project_id)
  if (d.state !== 'DRAFT' || s.revision !== d.base_revision) throw new Problem('WORKFLOW_CHANGED')
  if (version !== undefined) checkVersion(d.version, version)
  return { s, d, report: await validateGraph(tx, ctx, s, d) }
}

export async function publishDraft(tx: Tx, ctx: Context, id: string, version: number, background = false) {
  const { s, d, report } = await checkDraft(tx, ctx, id, version)
  await busyProject(tx, s.targets, 'publish')
  if (!report.valid)
    throw new Problem('VALIDATION_ERROR', [
      ...report.errors,
      ...report.missing.map((status) => ({ field: 'replacements.' + status, code: 'REQUIRED' })),
    ])
  const large =
    background ||
    (await tx
      .selectFrom('issues')
      .where('project_id', 'in', s.targets)
      .where('purged_at', 'is', null)
      .select('id')
      .offset(500)
      .limit(1)
      .executeTakeFirst())
  if (large) return enqueue(tx, ctx, 'WORKFLOW', { version }, s.targets, d.id)
  return publish(tx, ctx, s, d)
}
