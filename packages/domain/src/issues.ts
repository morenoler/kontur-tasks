import { operationalTypes } from './ops-scheme.js'
import { prepareTags, saveTags, assignment } from './issue-tags.js'
import { startApprovals } from './approval-rounds.js'
import type {} from '../../db/src/form-schema.js'
import { fieldRules, validateCustom, saveCustom } from './issue-fields.js'
import { invalidateAccess, lockAccess } from './access.js'
import { audit } from './audit.js'
import { forAudience } from './notification-audience.js'
import { notifyAssignment, notifyMentions } from './notifications.js'
import type { z } from 'zod'
import { sql, type Selectable } from 'kysely'
import type { DB, Tx } from '../../db/src/index.js'
import { newIssue, issuePatch } from '../../contracts/src/issues.js'
import type { Context } from './context.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { getIssue } from './issue-read.js'
import { canAssign, issueVisible, levelVisible, requireIssue, requireProject } from './permissions.js'
import { busyProject } from './job-store.js'

type Row = Selectable<DB['issues']>
export type CreateIssue = z.infer<typeof newIssue>
export type EditIssue = z.infer<typeof issuePatch>

export async function lockProject(tx: Tx, ctx: Context, id: string, exclusive = false) {
  // Read the committed switch marker before waiting behind the final transaction.
  await busyProject(tx, [id], 'switch')
  // Access-changing commands also lock the tenant before any project. Taking
  // our shared lock now avoids a project/tenant cycle at command storage.
  await tx
    .selectFrom('tenants')
    .select('id')
    .where('id', '=', ctx.tenant_id)
    .forShare()
    .executeTakeFirstOrThrow()
  const query = tx
    .selectFrom('projects')
    .select(['id', 'key', 'next_number', 'archived_at', 'default_security_level_id', 'default_assignee_id'])
    .where('id', '=', id)
    .where('tenant_id', '=', ctx.tenant_id)
  const project = await (exclusive ? query.forUpdate() : query.forShare()).executeTakeFirst()
  if (!project) throw new Problem('NOT_FOUND')
  if (project.archived_at) throw new Problem('CONFLICT')
  await busyProject(tx, [id], 'switch')
  return project
}

export async function lockIssue(
  tx: Tx,
  ctx: Context,
  id: string,
  action: string,
  version?: number,
  exclusive = false,
) {
  const locked = await lockAccessibleIssue(tx, ctx, id, action, exclusive)
  checkVersion(locked.row.version, version)
  return locked
}

// Relations lock their parent but guard their own state independently from
// the editable issue version.
export async function lockAccessibleIssue(
  tx: Tx,
  ctx: Context,
  id: string,
  action: string,
  exclusive = false,
) {
  const initial = await requireIssue(tx, ctx, id, action)
  await lockProject(tx, ctx, initial.project_id, exclusive)
  const row = await tx
    .selectFrom('issues as i')
    .where('i.id', '=', id)
    .where(issueVisible(ctx))
    .selectAll('i')
    .forUpdate('i')
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  if (row.project_id !== initial.project_id) throw new Problem('CONFLICT')
  const grant = await requireIssue(tx, ctx, id, action)
  return { row, grant }
}

export async function resolveType(tx: Tx, projectId: string, typeId: string, source?: 'OPS' | 'EXISTING') {
  const type = await tx
    .selectFrom('issue_types as it')
    .innerJoin('scheme_bindings as b', 'b.type_id', 'it.id')
    .innerJoin('workflow_versions as w', 'w.id', 'b.workflow_version_id')
    .select([
      'it.level',
      'it.parent_levels',
      'w.initial_status_id',
      'b.workflow_version_id',
      'b.scheme_version_id',
      sql<boolean>`exists(select from public.approval_rules apr where apr.tenant_id=b.tenant_id and apr.workflow_version_id=w.id and apr.status_id=w.initial_status_id)`.as(
        'initial_approval',
      ),
    ])
    .where('b.project_id', '=', projectId)
    .where('b.active', '=', true)
    .where('it.id', '=', typeId)
    .$if(!source, (q) => q.where('it.code', 'not in', operationalTypes))
    .where('it.active', '=', true)
    .where('w.state', '=', 'PUBLISHED')
    .executeTakeFirst()
  if (!type) invalid('type_id', 'UNAVAILABLE')
  return type
}

export async function validateParent(
  tx: Tx,
  ctx: Context,
  projectId: string,
  type: { level: number; parent_levels: number[] },
  parentId?: string | null,
  currentId?: string,
) {
  if (!parentId) {
    if (type.level === -1) invalid('parent_id', 'REQUIRED')
    return
  }
  if (parentId === currentId) invalid('parent_id', 'CYCLE')
  const parent = await tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as it', 'it.id', 'i.type_id')
    .select(['it.level', 'i.id', 'i.security_level_id'])
    .where('i.id', '=', parentId)
    .where('i.project_id', '=', projectId)
    .where(issueVisible(ctx))
    .executeTakeFirst()
  // Edges always point to a strictly higher level. Project lock serializes changes to the hierarchy.
  if (!parent || parent.level <= type.level || !type.parent_levels.includes(parent.level))
    invalid('parent_id', 'INVALID_PARENT')
  return parent.security_level_id
}

async function validateFields(
  tx: Tx,
  ctx: Context,
  projectId: string,
  permissions: string[],
  input: EditIssue,
  inherited: string | null | undefined,
  prior?: Row,
  useDefault = false,
) {
  const start = input.start_date === undefined ? prior?.start_date : input.start_date
  const due = input.due_date === undefined ? prior?.due_date : input.due_date
  if (start && due && start > due) invalid('due_date', 'BEFORE_START')
  if (input.security_level_id !== undefined) {
    if (inherited !== undefined) invalid('security_level_id', 'INHERITED')
    if (!useDefault && !permissions.includes('issue.set_security')) throw new Problem('FORBIDDEN')
    if (input.security_level_id) {
      const level = await tx
        .selectFrom('security_levels as l')
        .select('l.id')
        .where('l.id', '=', input.security_level_id)
        .where('l.project_id', '=', projectId)
        .where(levelVisible(sql`l.id`, sql`${ctx.user_id}::uuid`))
        .executeTakeFirst()
      if (!level && useDefault) throw new Problem('FORBIDDEN')
      if (!level) invalid('security_level_id', 'UNAVAILABLE')
    }
  }
  if (
    input.assignee_id !== undefined ||
    input.security_level_id !== undefined ||
    input.parent_id !== undefined
  ) {
    if (input.assignee_id !== undefined && !permissions.includes('issue.assign'))
      throw new Problem('FORBIDDEN')
    const assignee = input.assignee_id === undefined ? prior?.assignee_id : input.assignee_id
    const levelId =
      inherited !== undefined
        ? inherited
        : input.security_level_id === undefined
          ? prior?.security_level_id
          : input.security_level_id
    if (assignee && !(await canAssign(tx, ctx, projectId, assignee, levelId)))
      invalid('assignee_id', 'NOT_ASSIGNABLE')
  }
  if (input.reporter_id !== undefined && input.reporter_id !== (prior?.reporter_id ?? ctx.user_id)) {
    if (!permissions.includes('issue.report_as')) throw new Problem('FORBIDDEN')
    const target = await tx
      .selectFrom('project_access as pm')
      .select('pm.user_id')
      .where('pm.user_id', '=', input.reporter_id)
      .where('pm.project_id', '=', projectId)
      .executeTakeFirst()
    if (!target) invalid('reporter_id', 'UNAVAILABLE')
  }
  if (!prior || input.priority_id !== undefined) {
    const q = tx.selectFrom('priorities').select('id').where('active', '=', true)
    const priority = await (
      input.priority_id ? q.where('id', '=', input.priority_id) : q.where('code', '=', 'NORMAL')
    ).executeTakeFirst()
    if (!priority) invalid('priority_id', 'UNAVAILABLE')
    return priority.id
  }
  return prior.priority_id
}

type Diff = Record<string, unknown>
/** History, outbox, projection delivery and mutation all belong to the caller's transaction. */
export async function recordIssueChange(
  tx: Tx,
  ctx: Context,
  row: { id: string; version: string },
  kind: string,
  before_data: Diff,
  after_data: Diff,
  payload: Diff = {},
  occurredAt?: Date,
  consumers?: string[],
) {
  await tx
    .insertInto('issue_changes')
    .values({
      tenant_id: ctx.tenant_id,
      issue_id: row.id,
      issue_version: row.version,
      actor_id: ctx.user_id,
      kind,
      before_data,
      after_data,
      occurred_at: occurredAt ?? sql<Date>`clock_timestamp()`,
    })
    .execute()
  const delivery = occurredAt
    ? { payload, consumers }
    : await forAudience(tx, ctx, row.id, kind, payload, consumers)
  return emitEvent(
    tx,
    {
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      aggregate_type: 'issue',
      aggregate_id: row.id,
      aggregate_version: row.version,
      event_type: kind,
      correlation_id: ctx.trace_id,
      payload: delivery.payload,
    },
    delivery.consumers,
  )
}

export async function createIssue(
  tx: Tx,
  ctx: Context,
  projectId: string,
  request: CreateIssue,
  // Only local fixtures supply an identity and historical timestamp, never HTTP request data.
  fixture?: { id: string; at: Date },
) {
  await requireProject(tx, ctx, projectId, 'issue.create')
  const project = await lockProject(tx, ctx, projectId, true)
  const { permissions } = await requireProject(tx, ctx, projectId, 'issue.create')
  const id = await persistCreation(tx, ctx, project, request, permissions, fixture)
  return getIssue(tx, ctx, { id })
}

// Never construct a project grant for an anonymous submitter. Verify the disabled
// actor and the live binding, constrain the inputs again and return no read model.
const submittedIssue = newIssue.pick({
  type_id: true,
  summary: true,
  description: true,
  start_date: true,
  due_date: true,
  custom_fields: true,
})
export async function createServiceRequest(
  tx: Tx,
  ctx: Context,
  formId: string,
  revisionId: string,
  request: CreateIssue,
  portal?: 'LINK_BEFORE_APPROVAL',
) {
  const parsed = submittedIssue.safeParse(request)
  if (!parsed.success) invalid('answers')
  const binding = await tx
    .selectFrom('forms as f')
    .innerJoin('form_revisions as r', 'r.id', 'f.current_revision_id')
    .innerJoin('users as u', 'u.id', 'f.service_id')
    .select(['f.project_id', 'r.schema'])
    .where('f.id', '=', formId)
    .where('f.service_id', '=', ctx.user_id)
    .where('r.id', '=', revisionId)
    .where('u.state', '=', 'DISABLED')
    .where('u.form_service', '=', true)
    .executeTakeFirst()
  if (!binding || binding.schema.mode === 'CREATORS' || binding.schema.type_id !== parsed.data.type_id)
    throw new Problem('NOT_FOUND')
  const allowed = new Set(binding.schema.questions.map((q) => q.target))
  for (const k of [
    ...Object.keys(parsed.data).filter((k) => k !== 'type_id' && k !== 'custom_fields'),
    ...Object.keys(parsed.data.custom_fields ?? {}),
  ]) {
    if (!allowed.has(k)) invalid('answers')
  }
  const project = await lockProject(tx, ctx, binding.project_id, true)
  const prepared = await prepareCreation(tx, ctx, project, parsed.data, null)
  return prepared.save!(portal)
}

type CreationProject = Awaited<ReturnType<typeof lockProject>>
type Fixture = { id: string; at: Date }
// During import, a validated parent may still exist only in the preview.
// Persisted writes always resolve and verify the actual parent again.
export async function prepareCreation(
  tx: Tx,
  ctx: Context,
  project: CreationProject,
  request: CreateIssue,
  permissions: string[] | null,
  fixture?: Fixture,
  plannedParent?: { level: number; security_level_id: string | null },
  source?: 'OPS',
) {
  const service = permissions === null
  const parsed = newIssue.safeParse(request)
  if (!parsed.success) invalid('issue')
  const { custom_fields, labels, component_ids, ...input } = parsed.data
  const type = await resolveType(tx, project.id, input.type_id, source)
  if (
    plannedParent &&
    (plannedParent.level <= type.level || !type.parent_levels.includes(plannedParent.level))
  )
    invalid('parent_id', 'INVALID_PARENT')
  const parentLevel = plannedParent
    ? plannedParent.security_level_id
    : await validateParent(tx, ctx, project.id, type, input.parent_id)
  const useDefault =
    type.level !== -1 && input.security_level_id === undefined && !!project.default_security_level_id
  if (useDefault && !service) input.security_level_id = project.default_security_level_id
  const priority_id = await validateFields(
    tx,
    ctx,
    project.id,
    permissions ?? [],
    input,
    type.level === -1 ? parentLevel : undefined,
    undefined,
    useDefault,
  )
  // System defaults also apply to submissions whose creator has no read access.
  if (service && useDefault) input.security_level_id = project.default_security_level_id
  const scope = { project_id: project.id, type_id: input.type_id }
  const custom = await validateCustom(
    tx,
    ctx,
    scope,
    'CREATE',
    custom_fields,
    [],
    service ? await fieldRules(tx, ctx, scope, 'CREATE', true, 'form') : undefined,
  )

  const tags = await prepareTags(tx, ctx, project.id, { labels, component_ids })
  if (input.assignee_id === undefined && !fixture) {
    const fallback = await assignment(
      tx,
      service && project.default_assignee_id ? { ...ctx, user_id: project.default_assignee_id } : ctx,
      project.id,
      tags.lead,
      project.default_assignee_id,
      type.level === -1 ? parentLevel : input.security_level_id,
    )
    if (fallback) input.assignee_id = fallback
  }
  const prepared = { input, type, priority_id, tags, custom, service }
  // Only a concrete, validated parent can be used for an insert. A planned
  // parent in an import preview may not exist yet.
  return {
    ...prepared,
    save: plannedParent
      ? undefined
      : (portal?: 'LINK_BEFORE_APPROVAL'): Promise<string> =>
          insertCreation(tx, ctx, project, prepared, fixture, portal),
  }
}

async function persistCreation(
  tx: Tx,
  ctx: Context,
  project: CreationProject,
  request: CreateIssue,
  permissions: string[] | null,
  fixture?: Fixture,
) {
  const prepared = await prepareCreation(tx, ctx, project, request, permissions, fixture)
  return prepared.save!()
}

async function insertCreation(
  tx: Tx,
  ctx: Context,
  project: CreationProject,
  prepared: Omit<Awaited<ReturnType<typeof prepareCreation>>, 'save'>,
  fixture?: Fixture,
  portal?: 'LINK_BEFORE_APPROVAL',
): Promise<string> {
  const projectId = project.id
  const { input, type, priority_id, tags, custom, service } = prepared
  const key = project.key + '-' + project.next_number
  await tx
    .updateTable('projects')
    .set({ next_number: sql<string>`next_number+1` })
    .where('id', '=', project.id)
    .execute()
  const data = {
    ...input,
    project_id: project.id,
    key,
    creator_id: ctx.user_id,
    reporter_id: input.reporter_id ?? ctx.user_id,
    priority_id,
    status_id: type.initial_status_id,
    workflow_version_id: type.workflow_version_id,
  }
  const row = await tx
    .insertInto('issues')
    .values({
      ...data,
      tenant_id: ctx.tenant_id,
      ...(fixture && { id: fixture.id, created_at: fixture.at, updated_at: fixture.at }),
    })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('issue_keys')
    .values({ tenant_id: ctx.tenant_id, key, issue_id: row.id, is_current: true })
    .execute()
  await saveCustom(tx, ctx, row.id, custom.values)
  await saveTags(tx, ctx, project.id, row.id, tags.changes)
  const eventId = await recordIssueChange(
    tx,
    ctx,
    row,
    'issue.created',
    {},
    { ...data, ...custom.after, ...tags.after },
    { project_id: projectId, type_id: input.type_id },
    fixture?.at,
  )
  if (!fixture) {
    if (type.initial_approval && !(service && portal)) await startApprovals(tx, ctx, { issue: row.id })
    if (input.assignee_id) await notifyAssignment(tx, ctx, row.id, eventId, input.assignee_id)
    if (!service && input.description) await notifyMentions(tx, ctx, row.id, eventId, input.description)
  }
  return row.id
}

type CoreKey = keyof Omit<EditIssue, 'custom_fields' | 'labels' | 'component_ids'>
function compareValue(row: Row, key: CoreKey) {
  const value = row[key]
  return value !== null && ['points', 'remaining_seconds', 'original_seconds'].includes(key)
    ? Number(value)
    : value
}

export async function prepareEdit(tx: Tx, ctx: Context, id: string, request: EditIssue, version?: number) {
  const parsed = issuePatch.safeParse(request)
  if (!parsed.success) invalid('issue')
  const changesVisibility = parsed.data.parent_id !== undefined || parsed.data.security_level_id !== undefined
  if (changesVisibility) await lockAccess(tx, ctx)
  const { row, grant } = await lockIssue(tx, ctx, id, 'issue.edit', version, changesVisibility)
  return editDiff(tx, ctx, row, grant.permissions, parsed.data)
}

// Compute changes only. Writers always acquire the individual issue lock
// above, while a materialized preview may supply one authorized snapshot.
export async function editDiff(
  tx: Tx,
  ctx: Context,
  row: Row,
  permissions: string[],
  request: EditIssue,
  emptyScreen = false,
) {
  const { id } = row
  const { custom_fields, labels, component_ids, ...input } = request
  const changesVisibility = input.parent_id !== undefined || input.security_level_id !== undefined
  let inherited: string | null | undefined
  if (changesVisibility || (input.assignee_id && row.parent_id)) {
    const type = await resolveType(tx, row.project_id, row.type_id, 'EXISTING')
    if (input.parent_id !== undefined || type.level === -1) {
      const parentLevel = await validateParent(
        tx,
        ctx,
        row.project_id,
        type,
        input.parent_id === undefined ? row.parent_id : input.parent_id,
        id,
      )
      if (type.level === -1) inherited = parentLevel
    }
  }
  await validateFields(tx, ctx, row.project_id, permissions, input, inherited, row)
  const custom = await validateCustom(
    tx,
    ctx,
    { project_id: row.project_id, type_id: row.type_id, issue_id: id },
    'EDIT',
    custom_fields,
    [],
    emptyScreen ? [] : undefined,
  )
  const tags = await prepareTags(tx, ctx, row.project_id, { labels, component_ids }, id)
  const before: Diff = { ...custom.before, ...tags.before },
    after: Diff = { ...custom.after, ...tags.after }
  for (const key of Object.keys(input) as CoreKey[]) {
    const value = compareValue(row, key)
    if (value !== input[key]) {
      before[key] = value
      after[key] = input[key]
    }
  }
  return { row, input, before, after, tags, custom, inherited }
}

export async function editIssue(tx: Tx, ctx: Context, id: string, request: EditIssue, version?: number) {
  const { row, input, before, after, tags, custom, inherited } = await prepareEdit(
    tx,
    ctx,
    id,
    request,
    version,
  )
  if (Object.keys(after).length) {
    const updated = await tx
      .updateTable('issues')
      .set({ ...input, updated_at: sql<Date>`clock_timestamp()`, version: sql<string>`version+1` })
      .where('id', '=', id)
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    await saveCustom(tx, ctx, id, custom.values)
    await saveTags(tx, ctx, row.project_id, id, tags.changes)
    const eventId = await recordIssueChange(tx, ctx, updated, 'issue.updated', before, after, {
      fields: Object.keys(after).filter((k) => !k.startsWith('cf[')),
    })
    if ('security_level_id' in after || (inherited !== undefined && 'parent_id' in after)) {
      await invalidateAccess(tx, ctx)
      await audit(tx, ctx, {
        action: 'issue.security',
        target_type: 'issue',
        target_id: id,
        changes: { inherited: inherited !== undefined, restricted: !!(inherited ?? input.security_level_id) },
      })
    }
    if ('assignee_id' in after && input.assignee_id)
      await notifyAssignment(tx, ctx, id, eventId, input.assignee_id)
    if ('description' in after && input.description)
      await notifyMentions(tx, ctx, id, eventId, input.description)
  }
  return getIssue(tx, ctx, { id })
}
