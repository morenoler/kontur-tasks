import { commonWorkflowFields } from './workflow-fields.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { Context } from './context.js'
import { requireManager } from './context.js'
import { permissionsFor, requireProject } from './permissions.js'
import { Problem } from './errors.js'
import type {
  WorkflowGraph,
  SchemeView,
  AffectedProject,
  WorkflowDraft,
} from '../../contracts/src/workflows.js'
import { graph } from '../../contracts/src/workflows.js'
import type { ProjectTemplate } from '../../contracts/src/templates.js'
import { preset } from './workflow-presets.js'
import { presets } from './project-templates.js'

// Access applies to each affected project. Never silently publish a shared
// revision to the subset that happens to be visible to its author.
export async function schemeScope(tx: Tx, ctx: Context, id: string, local?: string | null) {
  const row = await tx
    .selectFrom('schemes as s')
    .innerJoin('scheme_versions as v', 'v.scheme_id', 's.id')
    .select(['s.id', 's.name', 's.management_mode', 'v.revision', 'v.id as base_id', 'v.graph'])
    .where('s.id', '=', id)
    .where('s.active', '=', true)
    .where('v.state', '=', 'PUBLISHED')
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  let target = tx
    .selectFrom('projects as p')
    .leftJoin('project_access as pm', (j) =>
      j.onRef('pm.project_id', '=', 'p.id').on('pm.user_id', '=', ctx.user_id),
    )
    .where('p.scheme_id', '=', id)
    .select(['p.id', 'p.name', 'p.key', 'p.archived_at', 'pm.role', 'pm.denies', 'pm.allows'])
  if (local) target = target.where('p.id', '=', local)
  const rows = await target.orderBy('p.key').execute()
  if (!rows.length || rows.some((r) => !r.role)) throw new Problem('NOT_FOUND')
  if (local && row.management_mode !== 'COMPANY') throw new Problem('CONFLICT')
  if (!local && row.management_mode === 'COMPANY') requireManager(ctx)
  for (const r of rows) {
    if (
      !permissionsFor({ role: r.role!, allows: r.allows!, denies: r.denies! }).includes('project.configure')
    )
      throw new Problem('FORBIDDEN')
    if (r.archived_at) throw new Problem('CONFLICT')
  }
  const targets = rows.map((r) => r.id)
  const types = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 't.id', 'b.type_id')
    .where('b.active', '=', true)
    .where('b.scheme_version_id', '=', row.base_id)
    .where('b.project_id', 'in', targets)
    .select(['t.id', 't.code', 't.name', 't.name_en', 't.level', 'b.project_id', 'b.workflow_version_id'])
    .orderBy('t.position')
    .orderBy('t.id')
    .execute()
  const workflow_version_id = types[0]?.workflow_version_id
  if (!workflow_version_id || types.some((t) => t.workflow_version_id !== workflow_version_id))
    throw new Problem('CONFLICT')
  const projects: AffectedProject[] = rows.map(({ id, key, name }) => ({
    id,
    key,
    name,
    types: types
      .filter((t) => t.project_id === id)
      .map(({ id, code, name, name_en, level }) => ({ id, code, name, name_en, level })),
  }))
  if (projects.some((p) => !p.types.length)) throw new Problem('CONFLICT')
  return { ...row, projects, targets, workflow_version_id, local_only: !!local }
}
export type Scope = Awaited<ReturnType<typeof schemeScope>>

// The original installations predate stored snapshots. Recover their graph
// from immutable workflow rows, including retired revisions for rollback.
async function graphFromWorkflow(tx: Tx, id: string): Promise<WorkflowGraph> {
  const w = await tx
    .selectFrom('workflow_versions')
    .select('initial_status_id')
    .where('id', '=', id)
    .executeTakeFirstOrThrow()
  const transitions = await tx
    .selectFrom('transitions')
    .select(['code', 'name', 'name_en', 'from_status_id', 'to_status_id', 'conditions', 'actions', 'form'])
    .where('workflow_version_id', '=', id)
    .orderBy('position')
    .orderBy('id')
    .execute()
  const ids = [
    ...new Set([w.initial_status_id, ...transitions.flatMap((a) => [a.from_status_id, a.to_status_id])]),
  ]
  const states = await tx
    .selectFrom('statuses')
    .where('id', 'in', ids)
    .select([
      'id as status_id',
      'category as column',
      sql<boolean>`id=${w.initial_status_id}::uuid`.as('initial'),
    ])
    .orderBy('position')
    .orderBy('id')
    .execute()
  return graph.parse({ states, transitions })
}
export async function activeGraph(tx: Tx, scope: Scope) {
  return scope.graph ?? graphFromWorkflow(tx, scope.workflow_version_id)
}
export async function sourceGraph(
  tx: Tx,
  ctx: Context,
  scope: Scope,
  revision?: number,
  template?: ProjectTemplate,
) {
  if (template) {
    const def = presets[template].process
    if (def) return graphFromWorkflow(tx, (await preset(tx, ctx.tenant_id, def)).workflow_version_id)
    const standard = await tx
      .selectFrom('workflow_versions as v')
      .innerJoin('workflows as w', 'w.id', 'v.workflow_id')
      .where('w.code', '=', 'STANDARD')
      .where('v.state', '=', 'PUBLISHED')
      .select('v.id')
      .executeTakeFirstOrThrow()
    return graphFromWorkflow(tx, standard.id)
  }
  if (!revision || revision === scope.revision) return activeGraph(tx, scope)
  const old = await tx
    .selectFrom('scheme_versions as v')
    .innerJoin('scheme_bindings as b', 'b.scheme_version_id', 'v.id')
    .where('v.scheme_id', '=', scope.id)
    .where('v.revision', '=', revision)
    .where('v.state', '=', 'RETIRED')
    .select(['v.graph', 'b.workflow_version_id'])
    .executeTakeFirst()
  if (!old) throw new Problem('NOT_FOUND')
  return old.graph ?? graphFromWorkflow(tx, old.workflow_version_id)
}
export async function availableStatuses(tx: Tx) {
  return tx
    .selectFrom('statuses')
    .where('active', '=', true)
    .where(sql<boolean>`code !~ '^(INCIDENT|PROBLEM|CHANGE)_'`)
    .select(['id', 'code', 'name', 'name_en', 'category'])
    .orderBy('position')
    .orderBy('id')
    .execute()
}

export async function getScheme(tx: Tx, ctx: Context, id: string, local?: string): Promise<SchemeView> {
  const s = await schemeScope(tx, ctx, id, local)
  const revisions = await tx
    .selectFrom('scheme_versions')
    .where('scheme_id', '=', id)
    .where('state', '!=', 'DRAFT')
    .select('revision')
    .orderBy('revision', 'desc')
    .execute()
  const drafts = await tx
    .selectFrom('workflow_drafts as d')
    .innerJoin('scheme_versions as v', 'v.id', 'd.base_id')
    .where('v.scheme_id', '=', id)
    .where('d.state', '=', 'DRAFT')
    .where('d.author_id', '=', ctx.user_id)
    .where('d.project_id', local ? '=' : 'is', local ?? null)
    .select([
      'd.id',
      'd.project_id',
      'v.revision as base_revision',
      sql<number>`d.version::int`.as('version'),
    ])
    .orderBy('d.updated_at', 'desc')
    .orderBy('d.id')
    .execute()
  return {
    id,
    name: s.name,
    management_mode: s.management_mode,
    revision: s.revision,
    workflow_version_id: s.workflow_version_id,
    projects: s.projects,
    graph: await activeGraph(tx, s),
    statuses: await availableStatuses(tx),
    fields: await commonWorkflowFields(tx, ctx, s),
    drafts,
    revisions: revisions.map((r) => r.revision),
    local_only: s.local_only,
  }
}

// Author-only working copies. A successful local copy can be replayed after
// the project has detached from the old scheme. Recheck the new grant too.
export async function readDraft(tx: Tx, ctx: Context, id: string, lock = false): Promise<WorkflowDraft> {
  const query = tx
    .selectFrom('workflow_drafts as d')
    .innerJoin('scheme_versions as v', 'v.id', 'd.base_id')
    .select([
      'd.id',
      'd.project_id',
      'd.state',
      'd.graph',
      'd.replacements',
      'v.scheme_id',
      'v.revision as base_revision',
      sql<number>`d.version::int`.as('version'),
    ])
    .where('d.id', '=', id)
    .where('d.author_id', '=', ctx.user_id)
  const draft = await (lock ? query.forUpdate('d') : query).executeTakeFirst()
  if (!draft) throw new Problem('NOT_FOUND')
  return draft
}
export async function requireDraft(tx: Tx, ctx: Context, id: string) {
  const d = await readDraft(tx, ctx, id)
  if (d.project_id) await requireProject(tx, ctx, d.project_id, 'project.configure')
  else await schemeScope(tx, ctx, d.scheme_id)
  return d
}
