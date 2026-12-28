import { startApprovals } from './approval-rounds.js'
import { installApprovalRules } from './approval-rules.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { WorkflowDraft, WorkflowGraph } from '../../contracts/src/workflows.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { projectEvent } from './projects.js'
import { getScheme, type Scope } from './workflow-model.js'
import { serviceWorkflowChanged } from './service-sla.js'

async function install(tx: Tx, tenant_id: string, scope: Scope, graph: WorkflowGraph) {
  let id = scope.id,
    revision = scope.revision + 1
  const management_mode = scope.local_only ? 'TEAM' : scope.management_mode
  const name = scope.local_only ? scope.projects[0]!.name : scope.name
  if (scope.local_only) {
    const own = await tx
      .insertInto('schemes')
      .values({ tenant_id, name, management_mode })
      .returning('id')
      .executeTakeFirstOrThrow()
    id = own.id
    revision = 1
  } else {
    await tx
      .updateTable('scheme_versions')
      .set({ state: 'RETIRED' })
      .where('id', '=', scope.base_id)
      .execute()
    await tx
      .updateTable('schemes')
      .set({ version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
      .where('id', '=', id)
      .execute()
  }
  const scheme = await tx
    .insertInto('scheme_versions')
    .values({ tenant_id, scheme_id: id, state: 'PUBLISHED', revision, graph })
    .returning('id')
    .executeTakeFirstOrThrow()
  // Give every edited scheme an independent workflow. Catalog workflows stay
  // published for other schemes and for future projects from the template.
  const code = 'WF_' + id.replaceAll('-', '').toUpperCase()
  let workflow = await tx.selectFrom('workflows').where('code', '=', code).select('id').executeTakeFirst()
  if (!workflow)
    workflow = await tx
      .insertInto('workflows')
      .values({ tenant_id, code, name, name_en: name })
      .returning('id')
      .executeTakeFirstOrThrow()
  else
    await tx
      .updateTable('workflow_versions')
      .set({ state: 'RETIRED' })
      .where('workflow_id', '=', workflow.id)
      .where('state', '=', 'PUBLISHED')
      .execute()
  const version = await tx
    .insertInto('workflow_versions')
    .values({
      tenant_id,
      workflow_id: workflow.id,
      revision,
      state: 'PUBLISHED',
      initial_status_id: graph.states.find((s) => s.initial)!.status_id,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const arcs = await tx
    .insertInto('transitions')
    .values(
      graph.transitions.map((tr, position) => ({
        ...tr,
        position,
        tenant_id,
        workflow_version_id: version.id,
      })),
    )
    .returning(['id', 'code', 'from_status_id'])
    .execute()
  await installApprovalRules(tx, tenant_id, version.id, graph, arcs)
  return {
    scheme_id: id,
    management_mode,
    revision,
    scheme_version_id: scheme.id,
    workflow_version_id: version.id,
  }
}

async function remapBoard(tx: Tx, tenant_id: string, project_id: string, graph: WorkflowGraph) {
  const boards = await tx
    .selectFrom('boards')
    .select(['id', 'follows_workflow'])
    .where('project_id', '=', project_id)
    .orderBy('id')
    .forUpdate()
    .execute()
  for (const { id: board_id, follows_workflow } of boards) {
    const columns = await tx
      .selectFrom('board_columns')
      .select(['id', 'position'])
      .where('board_id', '=', board_id)
      .orderBy('position')
      .execute()
    if (columns.length < 2) throw new Problem('CONFLICT')
    const last = columns.at(-1)!.id
    const targets = { TODO: columns[0]!.id, IN_PROGRESS: columns[columns.length > 2 ? 1 : 0]!.id, DONE: last }
    const previous = await tx
      .selectFrom('board_column_statuses')
      .select(['column_id', 'status_id'])
      .where('board_id', '=', board_id)
      .execute()
    const assigned = new Map(previous.map((m) => [m.status_id, m.column_id]))
    // Defaults follow the graph. On a customized board preserve deliberate
    // omissions, and put all terminal states in the last column.
    const dedicated = await tx
      .selectFrom('project_statuses as ps')
      .innerJoin('statuses as s', 's.id', 'ps.status_id')
      .select(['s.id as status_id', 's.category as column'])
      .where('ps.project_id', '=', project_id)
      .where(sql<boolean>`s.code ~ '^(INCIDENT|PROBLEM|CHANGE)_'`)
      .execute()
    const ids = new Set(graph.states.map((s) => s.status_id))
    const mappings = [...graph.states, ...dedicated.filter((s) => !ids.has(s.status_id))].flatMap((s) => {
      const column_id = follows_workflow
        ? targets[s.column]
        : s.column === 'DONE'
          ? last
          : assigned.get(s.status_id)
      return column_id && (column_id !== last || s.column === 'DONE')
        ? [{ tenant_id, board_id, status_id: s.status_id, column_id }]
        : []
    })
    await tx.deleteFrom('board_column_statuses').where('board_id', '=', board_id).execute()
    if (mappings.length) await tx.insertInto('board_column_statuses').values(mappings).execute()
    await tx
      .updateTable('boards')
      .set({ version: sql<string>`version+1`, updated_at: new Date() })
      .where('id', '=', board_id)
      .execute()
  }
}

// One set-based change writes every version, history row, event and delivery.
// A failure at any point aborts the same transaction as the revision switch.
// Visibility limits the preview. The write must move the entire scheme,
// including protected cards, and return no issue-level data to the editor.
async function migrate(
  tx: Tx,
  ctx: Context,
  scope: Scope,
  draft: WorkflowDraft,
  workflow: string,
  jobId?: string,
) {
  // Prepared rows are valid only while the source status still matches.
  // New or edited cards use the same validated fallback mapping at commit.
  await sql`with mapping as (
   select * from jsonb_to_recordset(${JSON.stringify(draft.replacements)}::jsonb)
    as m(from_status_id uuid,to_status_id uuid,resolution_id uuid)
 ), old as materialized (
   select i.id,i.status_id,i.workflow_version_id,i.resolution_id,i.resolved_at,
      coalesce(prepared.to_status_id,m.to_status_id,i.status_id) as target,
      coalesce(prepared.resolution_id,m.resolution_id) as replacement,
      s.category='DONE' as done
   from public.issues i left join public.workflow_migration_items prepared
    on prepared.job_id=${jobId ?? null}::uuid and prepared.issue_id=i.id and prepared.tenant_id=i.tenant_id and prepared.from_status_id=i.status_id
   left join mapping m on prepared.id is null and m.from_status_id=i.status_id
   join public.statuses s on s.tenant_id=i.tenant_id and s.id=coalesce(prepared.to_status_id,m.to_status_id,i.status_id)
   where i.tenant_id=${ctx.tenant_id}::uuid and i.project_id=any(${scope.targets}::uuid[]) and i.purged_at is null and i.workflow_version_id=${scope.workflow_version_id}::uuid
 ), changed as (
   update public.issues i set
     workflow_version_id=${workflow}::uuid,status_id=o.target,version=i.version+1,updated_at=statement_timestamp(),
     resolution_id=case when o.done then coalesce(o.replacement,o.resolution_id) end,
     resolved_at=case when o.done then coalesce(o.resolved_at,statement_timestamp()) end
   from old o where i.id=o.id and i.tenant_id=${ctx.tenant_id}::uuid
   returning i.id,i.tenant_id,i.project_id,i.version,i.updated_at,
     jsonb_build_object('workflow_version_id',o.workflow_version_id,'status_id',o.status_id,'resolution_id',o.resolution_id,'resolved_at',o.resolved_at) as before_data,
     jsonb_build_object('workflow_version_id',i.workflow_version_id,'status_id',i.status_id,'resolution_id',i.resolution_id,'resolved_at',i.resolved_at) as after_data
 ), history as (
   insert into public.issue_changes(tenant_id,issue_id,issue_version,actor_id,kind,before_data,after_data,occurred_at)
   select tenant_id,id,version,${ctx.user_id}::uuid,'issue.workflow_changed',before_data,after_data,updated_at from changed
 ), events as (
   insert into public.outbox_events(tenant_id,aggregate_type,aggregate_id,aggregate_version,actor_id,correlation_id,event_type,payload,occurred_at)
   select tenant_id,'issue',id,version,${ctx.user_id}::uuid,${ctx.trace_id}::uuid,'issue.workflow_changed',
     jsonb_build_object('project_id',project_id),updated_at from changed
   returning id,tenant_id
 )
 insert into public.deliveries(tenant_id,event_id,consumer) select tenant_id,id,'journal' from events`.execute(
    tx,
  )
}

export async function publish(tx: Tx, ctx: Context, scope: Scope, draft: WorkflowDraft, jobId?: string) {
  const tenant_id = ctx.tenant_id
  const { scheme_id, scheme_version_id, revision, workflow_version_id, management_mode } = await install(
    tx,
    tenant_id,
    scope,
    draft.graph,
  )
  await tx
    .updateTable('scheme_bindings')
    .set({ active: false })
    .where('project_id', 'in', scope.targets)
    .where('scheme_version_id', '=', scope.base_id)
    .where('active', '=', true)
    .execute()
  for (const project of scope.projects) {
    const project_id = project.id
    await tx
      .insertInto('scheme_bindings')
      .values(
        project.types.map((t) => ({
          tenant_id,
          project_id,
          type_id: t.id,
          scheme_version_id,
          workflow_version_id,
        })),
      )
      .execute()
    await remapBoard(tx, tenant_id, project_id, draft.graph)
    const row = await tx
      .updateTable('projects')
      .set({
        scheme_id,
        management_mode,
        version: sql<string>`version+1`,
        updated_at: sql<Date>`clock_timestamp()`,
      })
      .where('id', '=', project_id)
      .returning('version')
      .executeTakeFirstOrThrow()
    await projectEvent(tx, ctx, project_id, row.version, 'project.workflow_published', {
      scheme_id,
      revision,
      workflow_version_id,
      previous_revision: scope.revision,
      draft_id: draft.id,
    })
  }
  await migrate(tx, ctx, scope, draft, workflow_version_id, jobId)
  await serviceWorkflowChanged(tx, ctx, workflow_version_id)
  if (draft.graph.states.some((s) => s.approval))
    await startApprovals(tx, ctx, { workflow: workflow_version_id })
  await tx
    .updateTable('workflow_drafts')
    .set({ state: 'PUBLISHED', version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
    .where('id', '=', draft.id)
    .execute()
  return getScheme(tx, ctx, scheme_id)
}
