import type {} from '../../db/src/m1-schema.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { z } from 'zod'
import { readRules, type NotificationRules } from '../../contracts/src/notification-rules.js'
import {
  newProject,
  projectNavigation,
  type projectQuery,
  projectTemplate,
  notificationRules,
} from '../../contracts/src/projects.js'
import { installForm, prepareScheme, presets, templateSettings } from './project-templates.js'
import { levelVisible, canAssign } from './permissions.js'
import { projectOrder, safeView, type ProjectNavigation } from '../../contracts/src/navigation.js'
import type { MembershipRole, Tx } from '../../db/src/index.js'
import type { Project, ProjectDetail, ProjectRole, ProjectUser } from '../../contracts/src/types.js'
import { audit } from './audit.js'
import { installDiscovery } from './discovery-access.js'
import { compatibleTemplate } from '../../contracts/src/templates.js'
import { hasFeature, requireFeature } from './features.js'
import type { Context } from './context.js'
import { requireOrganizationAction } from './organization-policy.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'
import { permissionsFor, requireAdministrator, requireProject, type ProjectGrant } from './permissions.js'

const name = z
  .string()
  .trim()
  .refine(
    (value) => Array.from(value).length >= 1 && Array.from(value).length <= 120 && !/\p{Cc}/u.test(value),
  )
const creation = newProject.extend({ name })
const modification = z
  .strictObject({
    name: name.optional(),
    navigation: projectNavigation.optional(),
    notifications: notificationRules.optional(),
    default_assignee_id: z.uuid().nullable().optional(),
  })
  .refine(
    (input) =>
      input.name !== undefined ||
      input.navigation !== undefined ||
      input.notifications !== undefined ||
      input.default_assignee_id !== undefined,
  )
const assignment = z.strictObject({
  user_id: z.uuid().transform((value) => value.toLowerCase()),
  role: z.enum(['project_admin', 'member', 'viewer', 'guest', 'agent']),
})
const replacement = z.strictObject({ members: z.array(assignment), preview: z.boolean().optional() })

export type ProjectCreation = z.infer<typeof creation>
export type ProjectReplacement = { members: { user_id: string; role: ProjectRole }[]; preview?: boolean }
export type ProjectReplacementResult = ProjectDetail | { removed: ProjectUser[]; access_lost?: true }

export interface ProvisionIds {
  project?: string
  bug?: string
  close?: string
  fixed?: string
}

const types = [
  ['BUG', 'Ошибка', 'Bug', 0, [1]],
  ['TASK', 'Задача', 'Task', 0, [1]],
  ['STORY', 'История', 'Story', 0, [1]],
  ['SUBTASK', 'Подзадача', 'Subtask', -1, [0]],
  ['EPIC', 'Эпик', 'Epic', 1, []],
] as const
const priorities = [
  ['LOW', 'Низкий', 'Low'],
  ['NORMAL', 'Обычный', 'Normal'],
  ['HIGH', 'Высокий', 'High'],
  ['CRITICAL', 'Критический', 'Critical'],
] as const
const resolutions = [
  ['FIXED', 'Исправлено', 'Fixed'],
  ['DUPLICATE', 'Дубликат', 'Duplicate'],
  ['WONT_DO', 'Отклонено', "Won't do"],
] as const
const statuses = [
  ['TODO', 'Открыта', 'Open', 'TODO'],
  ['DOING', 'В работе', 'In progress', 'IN_PROGRESS'],
  ['REVIEW', 'Проверка', 'Review', 'IN_PROGRESS'],
  ['DONE', 'Готова', 'Done', 'DONE'],
] as const
const transitions = [
  ['TODO', 'DOING', 'Начать работу', 'Start'],
  ['DOING', 'TODO', 'Вернуть в открытые', 'Stop'],
  ['DOING', 'REVIEW', 'На проверку', 'Submit for review'],
  ['REVIEW', 'DOING', 'На доработку', 'Request changes'],
  ['REVIEW', 'DONE', 'Завершить', 'Complete'],
  ['DONE', 'TODO', 'Открыть снова', 'Reopen'],
] as const
const columns = [
  ['TODO', 'К выполнению', 'To do'],
  ['IN_PROGRESS', 'В работе', 'In progress'],
  ['DONE', 'Готово', 'Done'],
] as const

async function installStandard(tx: Tx, tenant_id: string, ids: ProvisionIds) {
  const typeRows = await tx
    .insertInto('issue_types')
    .values(
      types.map(([code, name, name_en, level, parents], position) => ({
        tenant_id,
        name,
        name_en,
        position,
        level,
        code,
        parent_levels: [...parents],
        id: code === 'BUG' ? ids.bug : undefined,
      })),
    )
    .returningAll()
    .execute()
  await tx
    .insertInto('priorities')
    .values(
      priorities.map(([code, name, name_en], position) => ({ tenant_id, name, name_en, position, code })),
    )
    .returningAll()
    .execute()
  await tx
    .insertInto('resolutions')
    .values(
      resolutions.map(([code, name, name_en], position) => ({
        tenant_id,
        name,
        name_en,
        position,
        code,
        id: code === 'FIXED' ? ids.fixed : undefined,
      })),
    )
    .returningAll()
    .execute()
  const statusRows = await tx
    .insertInto('statuses')
    .values(
      statuses.map(([code, name, name_en, category], position) => ({
        tenant_id,
        name,
        name_en,
        position,
        code,
        category,
      })),
    )
    .returningAll()
    .execute()
  const status = (code: string) => statusRows.find((row) => row.code === code)!.id
  const workflow = await tx
    .insertInto('workflows')
    .values({
      tenant_id,
      code: 'STANDARD',
      name: 'Стандартный',
      name_en: 'Standard',
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const version = await tx
    .insertInto('workflow_versions')
    .values({
      tenant_id,
      workflow_id: workflow.id,
      state: 'PUBLISHED',
      initial_status_id: status('TODO'),
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  await tx
    .insertInto('transitions')
    .values(
      transitions.map(([from, to, name, name_en], position) => ({
        tenant_id,
        workflow_version_id: version.id,
        code: from + '_' + to,
        id: from === 'REVIEW' && to === 'DONE' ? ids.close : undefined,
        from_status_id: status(from),
        to_status_id: status(to),
        position,
        name,
        name_en,
        form: to === 'DONE' ? { resolution_id: { required: true } } : {},
      })),
    )
    .execute()
  return { types: typeRows, statuses: statusRows, workflow_version_id: version.id }
}

// Per-tenant catalog installation runs under the same lock as role changes.
// Template revisions already applied to projects remain untouched.
async function standard(tx: Tx, tenantId: string, ids: ProvisionIds) {
  const installed = await tx
    .selectFrom('workflows as w')
    .innerJoin('workflow_versions as v', 'v.workflow_id', 'w.id')
    .select('v.id')
    .where('w.tenant_id', '=', tenantId)
    .where('w.code', '=', 'STANDARD')
    .where('w.active', '=', true)
    .where('v.state', '=', 'PUBLISHED')
    .executeTakeFirst()
  if (!installed) return installStandard(tx, tenantId, ids)
  const typeRows = await tx
    .selectFrom('issue_types')
    .selectAll()
    .where('active', '=', true)
    .where(
      'code',
      'in',
      types.map(([code]) => code),
    )
    .execute()
  const statusRows = await tx
    .selectFrom('statuses')
    .selectAll()
    .where('active', '=', true)
    .where(
      'code',
      'in',
      statuses.map(([code]) => code),
    )
    .execute()
  if (typeRows.length !== types.length || statusRows.length !== statuses.length) throw new Problem('CONFLICT')
  return { types: typeRows, statuses: statusRows, workflow_version_id: installed.id }
}

async function lockTenant(tx: Tx, tenantId: string) {
  const tenant = await tx
    .selectFrom('tenants')
    .select('access_revision')
    .where('id', '=', tenantId)
    .where('id', '=', sql<string>`public.current_tenant_id()`)
    .where('state', '=', 'ACTIVE')
    .forNoKeyUpdate()
    .executeTakeFirst()
  if (!tenant) throw new Problem('NOT_FOUND')
  return tenant
}

export async function projectEvent(
  tx: Tx,
  ctx: Pick<Context, 'tenant_id' | 'user_id' | 'trace_id'>,
  id: string,
  version: string,
  action: string,
  changes: Record<string, unknown>,
  subjectId?: string,
) {
  await audit(tx, ctx, { target_type: 'project', target_id: id, subject_id: subjectId, action, changes })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: 'project',
    aggregate_id: id,
    aggregate_version: version,
    event_type: action,
    correlation_id: ctx.trace_id,
  })
}

export function createProject(tx: Tx, ctx: Context, input: ProjectCreation): Promise<ProjectDetail> {
  return provisionProject(tx, ctx, input, {})
}

/** Only trusted deployment fixtures provide IDs. HTTP callers use createProject. */
export async function provisionProject(
  tx: Tx,
  ctx: Context,
  input: ProjectCreation,
  ids: ProvisionIds,
  initialTeam: Assignment[] = [],
): Promise<ProjectDetail> {
  const checked = creation.safeParse(input)
  if (!checked.success) throw new Problem('VALIDATION_ERROR')
  const { key, kind, name: title, template } = checked.data
  if (kind === 'SERVICE' || kind === 'DISCOVERY') await requireFeature(tx, ctx, kind)
  if (!compatibleTemplate(kind, template)) invalid('template', 'INCOMPATIBLE')
  const tenant_id = ctx.tenant_id
  await lockTenant(tx, tenant_id)
  const actor = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('m.role')
    .where('m.id', '=', ctx.membership_id)
    .where('m.user_id', '=', ctx.user_id)
    .where('u.state', '=', 'ACTIVE')
    .where('m.state', '=', 'ACTIVE')
    .executeTakeFirst()
  if (!actor) throw new Problem('NOT_FOUND')
  await requireOrganizationAction(tx, { ...ctx, role: actor.role }, 'project.create')
  const stock = await standard(tx, tenant_id, ids)
  const catalog = await prepareScheme(tx, { ...ctx, role: actor.role }, checked.data, stock)
  const project = await tx
    .insertInto('projects')
    .values({
      id: ids.project,
      tenant_id,
      key,
      name: title,
      kind,
      template,
      scheme_id: catalog.id,
      management_mode: checked.data.management_mode,
      settings: templateSettings(template),
    })
    .onConflict((c) => c.columns(['tenant_id', 'key']).doNothing())
    .returning(['id', 'version'])
    .executeTakeFirst()
  if (!project) throw new Problem('PROJECT_KEY_TAKEN')
  const scope = { tenant_id, project_id: project.id }
  await tx
    .insertInto('project_members')
    .values({ ...scope, user_id: ctx.user_id, role: 'project_admin' })
    .execute()
  await sql`select public.install_project_dashboard(${tenant_id}::uuid,${project.id}::uuid,${ctx.user_id}::uuid)`.execute(
    tx,
  )
  if (initialTeam.length) {
    if (initialTeam.some((person) => person.user_id === ctx.user_id)) invalid('members', 'DUPLICATE')
    await validateMembers(tx, project.id, initialTeam)
    await grantMembers(tx, tenant_id, project.id, initialTeam)
  }
  await tx
    .insertInto('scheme_bindings')
    .values(
      catalog.types.map((type) => ({
        ...scope,
        type_id: type.id,
        scheme_version_id: catalog.revision_id,
        workflow_version_id: type.workflow_version_id,
      })),
    )
    .execute()
  if (kind === 'DISCOVERY') await installDiscovery(tx, ctx, project.id)
  await installForm(tx, ctx, project.id, template, catalog.types)
  const board = await tx
    .insertInto('boards')
    .values({
      ...scope,
      home_project_id: project.id,
      is_primary: true,
      name: title,
      kind: presets[template].board,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  const columnRows = await tx
    .insertInto('board_columns')
    .values(
      columns.map(([, name, name_en], position) => ({
        tenant_id,
        board_id: board.id,
        name,
        name_en,
        position,
      })),
    )
    .returning(['id', 'position'])
    .execute()
  await tx
    .insertInto('board_column_statuses')
    .values(
      catalog.statuses.map((status) => {
        const position = columns.findIndex(([category]) => category === status.category)
        const column = columnRows.find((row) => row.position === position)
        if (!column) throw new Problem('CONFLICT')
        return { tenant_id, board_id: board.id, column_id: column.id, status_id: status.id }
      }),
    )
    .execute()
  await projectEvent(
    tx,
    ctx,
    project.id,
    project.version,
    'project.created',
    {
      key,
      kind,
      template,
      template_revision: 1,
      management_mode: checked.data.management_mode ?? 'TEAM',
      scheme_id: catalog.id,
      role: 'project_admin',
      initial_team: initialTeam,
    },
    ctx.user_id,
  )
  return getProject(tx, ctx, project.id)
}

const primaryBacklog = sql<boolean>`(b.kind='SCRUM' or
  (b.kind='KANBAN' and b.layout @> '{"backlog":true}'::jsonb))`.as('backlog_enabled')

export function projectRows(tx: Tx, ctx: Context, activeOnly: boolean) {
  return tx
    .selectFrom('projects as p')
    .innerJoin('boards as b', 'b.home_project_id', 'p.id')
    .where('b.is_primary', '=', true)
    .innerJoin('project_access as pm', 'pm.project_id', 'p.id')
    .where('pm.user_id', '=', ctx.user_id)
    .where('p.tenant_id', '=', ctx.tenant_id)
    .$if(activeOnly, (b) => b.where('p.archived_at', 'is', null))
    .select([
      'p.id',
      'p.key',
      'p.name',
      'p.kind',
      'p.management_mode',
      'p.settings',
      'b.id as board_id',
      primaryBacklog,
      'p.version',
      'p.archived_at',
      'pm.role',
      'pm.allows',
      'pm.denies',
      sql<boolean>`exists(select 1 from public.favorites f where f.project_id = p.id
        and f.tenant_id = p.tenant_id and f.user_id = ${ctx.user_id}::uuid)`.as('favorite'),
    ])
}

type ProjectRow = Omit<Project, 'permissions' | 'archived_at' | 'version'> &
  ProjectGrant & {
    version: string
    archived_at: Date | null
    settings: Record<string, unknown>
  }
function projectDTO(row: ProjectRow, reports: boolean): Project {
  const enabled = !!row.backlog_enabled && !row.archived_at
  const saved = safeView(row.settings.start_view)
  const start =
    row.archived_at && ['calendar', 'timeline', 'reports', 'backlog'].includes(saved)
      ? 'summary'
      : saved === 'reports' && !reports
        ? 'summary'
        : saved === 'backlog' && !enabled
          ? 'board'
          : saved
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    kind: row.kind,
    management_mode: row.management_mode,
    start_view: start,
    backlog_enabled: enabled,
    board_id: row.board_id,
    favorite: row.favorite,
    version: Number(row.version),
    archived_at: row.archived_at?.toISOString() ?? null,
    permissions: permissionsFor(row, !!row.archived_at),
  }
}

// Resolve the feature once per page. Keep the original preference in settings
// so enabling reports again restores the administrator's chosen landing page.
export async function projectCards(tx: Tx, ctx: Context, rows: ProjectRow[]) {
  const reports =
    rows.some((row) => row.settings.start_view === 'reports') && (await hasFeature(tx, ctx, 'REPORTS'))
  return rows.map((row) => projectDTO(row, reports))
}

export async function listProjects(
  tx: Tx,
  ctx: Context,
  secret: string,
  params: z.infer<typeof projectQuery> = {},
) {
  const page = paging(ctx, secret, 'projects', params)
  const last = page.position<{ name: string; id: string; priority?: number }>()
  const archive = params.archived === 'true'
  let rows = projectRows(tx, ctx, !archive)
  if (params.permission)
    rows = rows.where(
      sql<boolean>`pm.role<>'guest' and 'data.export'=any(pm.allows) and not ('data.export'=any(pm.denies)) and p.archived_at is null`,
    )
  if (archive) rows = rows.where('p.archived_at', 'is not', null)
  // Only the matching key changes the default (name, id) sequence. A signed
  // cursor carries its rank as well, so later pages cannot repeat it.
  const exact = params.q?.toUpperCase()
  if (params.q) {
    const priority = sql<number>`case when p.key=${exact} then 0 else 1 end`
    rows = rows
      .where(
        sql<boolean>`strpos(lower((p.key || ' ' || p.name || ' ' || p.key) collate pg_catalog."pg_c_utf8"),
        lower(${params.q}::text collate pg_catalog."pg_c_utf8")) > 0`,
      )
      .orderBy(priority)
    if (last)
      rows = rows.where(
        sql<boolean>`(${priority},p.name,p.id)>(${last.priority}::int,${last.name},${last.id}::uuid)`,
      )
  } else if (last) rows = rows.where(sql<boolean>`(p.name,p.id)>(${last.name},${last.id}::uuid)`)
  const data = await rows
    .orderBy('p.name')
    .orderBy('p.id')
    .limit(page.size + 1)
    .execute()
  return page.finish(await projectCards(tx, ctx, data), (row) => ({
    name: row.name,
    id: row.id,
    ...(exact && { priority: row.key === exact ? 0 : 1 }),
  }))
}

async function visibleMembers(
  tx: Tx,
  ctx: Context,
  projectId: string,
  archived: boolean,
): Promise<ProjectUser[]> {
  let query = tx
    .selectFrom('project_access as pm')
    .innerJoin('users as u', 'u.id', 'pm.user_id')
    .select(['u.id', 'u.name', 'pm.role', 'pm.allows', 'pm.denies'])
    .where('pm.project_id', '=', projectId)
    .orderBy('u.name')
    .orderBy('u.id')
  if (ctx.role === 'guest') query = query.where('u.id', '=', ctx.user_id)
  const rows = await query.execute()
  return rows.map((user) => ({
    id: user.id,
    name: user.name,
    role: user.role,
    assignable: permissionsFor(user, archived).includes('issue.assignable'),
  }))
}

/** Only direct assignments belong in a membership replacement form. Reusing
 * the effective roster there would convert a temporary group grant to a direct one. */
async function directMembers(tx: Tx, projectId: string, members: ProjectUser[]): Promise<ProjectUser[]> {
  const assignable = new Set(members.filter((m) => m.assignable).map((m) => m.id))
  const rows = await tx
    .selectFrom('project_members as pm')
    .innerJoin('users as u', 'u.id', 'pm.user_id')
    .innerJoin('memberships as m', 'm.user_id', 'pm.user_id')
    .select(['u.id', 'u.name', 'pm.role'])
    .where('pm.project_id', '=', projectId)
    .where('pm.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .where('m.state', '=', 'ACTIVE')
    .orderBy('u.name')
    .orderBy('u.id')
    .execute()
  return rows.map((user) => ({ ...user, assignable: assignable.has(user.id) }))
}

export async function projectUsers(tx: Tx, ctx: Context, projectId: string): Promise<ProjectUser[]> {
  const project = await requireProject(tx, ctx, projectId)
  return visibleMembers(tx, ctx, projectId, !!project.archived_at)
}

export async function getProjectByKey(tx: Tx, ctx: Context, key: string) {
  const match = await projectRows(tx, ctx, false).where('p.key', '=', key.toUpperCase()).executeTakeFirst()
  if (!match) throw new Problem('NOT_FOUND')
  return getProject(tx, ctx, match.id)
}

export async function getProject(tx: Tx, ctx: Context, id: string): Promise<ProjectDetail> {
  const row = await projectRows(tx, ctx, false)
    .innerJoin('scheme_versions as sv', 'sv.scheme_id', 'p.scheme_id')
    .where('sv.state', '=', 'PUBLISHED')
    .select([
      'p.template',
      'p.template_revision',
      'p.default_assignee_id',
      'p.scheme_id',
      'sv.revision as scheme_revision',
      'b.kind as board_kind',
      sql<
        string | null
      >`case when ${levelVisible(sql`p.default_security_level_id`, sql`${ctx.user_id}::uuid`)} then p.default_security_level_id end`.as(
        'default_security_level_id',
      ),
    ])
    .where('p.id', '=', id)
    .executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const typeRows = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 't.id', 'b.type_id')
    .select(['t.id', 't.code', 't.name', 't.name_en', 't.level'])
    .where('b.project_id', '=', id)
    .where('b.active', '=', true)
    .where('t.active', '=', true)
    .orderBy('t.position')
    .orderBy('t.id')
    .execute()
  const statusRows = await tx
    .selectFrom('project_statuses as b')
    .innerJoin('statuses as s', 's.id', 'b.status_id')
    .select(['s.id', 's.code', 's.name', 's.name_en', 's.category'])
    .where('b.project_id', '=', id)
    .where('s.active', '=', true)
    .orderBy('s.position')
    .orderBy('s.id')
    .execute()
  const dictionary = (table: 'priorities' | 'resolutions') =>
    tx
      .selectFrom(table)
      .select(['id', 'code', 'name', 'name_en'])
      .where('active', '=', true)
      .orderBy('position')
      .orderBy('id')
      .execute()
  const project = (await projectCards(tx, ctx, [row]))[0]!
  const members = await visibleMembers(tx, ctx, id, !!row.archived_at)
  return {
    ...project,
    template: projectTemplate.parse(row.template),
    template_revision: row.template_revision,
    scheme_id: row.scheme_id,
    scheme_revision: row.scheme_revision,
    board_kind: row.board_kind,
    default_assignee_id: row.default_assignee_id,
    ...(row.default_security_level_id && { default_security_level_id: row.default_security_level_id }),
    ...(row.archived_at && { can_restore: permissionsFor(row).includes('project.configure') }),
    settings: row.settings,
    types: typeRows,
    statuses: statusRows,
    priorities: await dictionary('priorities'),
    resolutions: await dictionary('resolutions'),
    members,
    ...(project.permissions.includes('project.configure') && {
      direct_members: await directMembers(tx, id, members),
    }),
  }
}

async function configurable(tx: Tx, ctx: Context, id: string, version: number) {
  await lockTenant(tx, ctx.tenant_id)
  const grant = await requireProject(tx, ctx, id, 'project.configure')
  const current = await tx
    .selectFrom('projects')
    .select(['name', 'settings', 'version', 'archived_at', 'default_assignee_id'])
    .where('id', '=', grant.id)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow()
  if (current.archived_at) throw new Problem('CONFLICT')
  checkVersion(current.version, version)
  return current
}

export async function editProject(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  input: {
    name?: string
    navigation?: ProjectNavigation
    notifications?: NotificationRules
    default_assignee_id?: string | null
  },
): Promise<ProjectDetail> {
  const current = await configurable(tx, ctx, id, version)
  const checked = modification.safeParse(input)
  if (!checked.success) throw new Problem('VALIDATION_ERROR')
  const { name: title, navigation, notifications } = checked.data
  if (navigation?.start_view === 'reports' && current.settings.start_view !== 'reports')
    await requireFeature(tx, ctx, 'REPORTS')
  if (navigation?.start_view === 'backlog' && current.settings.start_view !== 'backlog') {
    const board = await tx
      .selectFrom('boards as b')
      .select(primaryBacklog)
      .where('b.home_project_id', '=', id)
      .where('b.is_primary', '=', true)
      .executeTakeFirstOrThrow()
    if (!board.backlog_enabled) invalid('navigation.start_view', 'UNAVAILABLE')
  }
  const changes: Record<string, unknown> = {}
  const tabs = projectOrder(current.settings.tabs)
  const start_view = safeView(current.settings.start_view)
  const settings: Record<string, unknown> = { ...current.settings, ...navigation }
  const default_assignee_id =
    checked.data.default_assignee_id === undefined
      ? current.default_assignee_id
      : (checked.data.default_assignee_id?.toLowerCase() ?? null)
  if (default_assignee_id !== current.default_assignee_id) {
    if (default_assignee_id && !(await canAssign(tx, ctx, id, default_assignee_id)))
      invalid('default_assignee_id', 'NOT_ASSIGNABLE')
    changes.default_assignee_id = { from: current.default_assignee_id, to: default_assignee_id }
  }
  if (notifications) {
    const from = readRules(current.settings.notifications),
      to = readRules(notifications)
    if (JSON.stringify(from) !== JSON.stringify(to)) {
      changes.notifications = { from, to }
      settings.notifications = to
    }
  }
  if (title && title !== current.name) changes.name = { from: current.name, to: title }
  if (
    navigation &&
    (navigation.start_view !== start_view || navigation.tabs.some((tab, i) => tab !== tabs[i]))
  )
    changes.navigation = { from: { tabs, start_view }, to: navigation }
  if (Object.keys(changes).length) {
    const changed = await tx
      .updateTable('projects')
      .set({
        name: title ?? current.name,
        default_assignee_id,
        settings,
        version: sql<string>`version+1`,
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .returning('version')
      .executeTakeFirstOrThrow()
    await projectEvent(tx, ctx, id, changed.version, 'project.updated', changes)
  }
  return getProject(tx, ctx, id)
}

function compatible(tenantRole: MembershipRole, projectRole: ProjectRole) {
  if (tenantRole === 'customer') return false
  return (tenantRole === 'guest') === (projectRole === 'guest')
}

export async function ensureCompatibleRole(
  tx: Tx,
  tenantId: string,
  userId: string,
  newTenantRole: MembershipRole,
) {
  const active = await tx
    .selectFrom('project_members')
    .select('role')
    .where('tenant_id', '=', tenantId)
    .where('user_id', '=', userId)
    .where('state', '=', 'ACTIVE')
    .execute()
  if (
    (newTenantRole === 'guest' && active.length > 1) ||
    active.some((row) => !compatible(newTenantRole, row.role))
  ) {
    throw new Problem('CONFLICT')
  }
}

type Assignment = { user_id: string; role: ProjectRole }

async function validateMembers(tx: Tx, projectId: string, requested: Assignment[]) {
  if (requested.some((m) => m.role === 'agent')) {
    const service = await tx
      .selectFrom('projects')
      .select('id')
      .where('id', '=', projectId)
      .where('kind', '=', 'SERVICE')
      .executeTakeFirst()
    if (!service) invalid('members', 'INVALID_ASSIGNMENT')
  }
  const ids = requested.map((row) => row.user_id)
  if (new Set(ids).size !== ids.length) invalid('members', 'DUPLICATE')
  const rows = await tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['m.role', 'm.user_id'])
    .where('m.user_id', 'in', ids)
    .where('m.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
    .execute()
  const byId = new Map(rows.map((row) => [row.user_id, row.role]))
  const guests: string[] = []
  for (const entry of requested) {
    const role = byId.get(entry.user_id)
    if (!role || !compatible(role, entry.role)) invalid('members', 'INVALID_ASSIGNMENT')
    if (role === 'guest') guests.push(entry.user_id)
  }
  if (guests.length) {
    const other = await tx
      .selectFrom('project_members')
      .select('id')
      .where('user_id', 'in', guests)
      .where('project_id', '!=', projectId)
      .where('state', '=', 'ACTIVE')
      .executeTakeFirst()
    if (other) throw new Problem('CONFLICT')
  }
}

async function grantMembers(tx: Tx, tenantId: string, projectId: string, members: Assignment[]) {
  if (!members.length) return
  await tx
    .insertInto('project_members')
    .values(
      members.map((row) => ({
        tenant_id: tenantId,
        project_id: projectId,
        user_id: row.user_id,
        role: row.role,
      })),
    )
    .onConflict((c) =>
      c.columns(['tenant_id', 'project_id', 'user_id']).doUpdateSet({
        role: sql<ProjectRole>`excluded.role`,
        state: 'ACTIVE',
        version: sql<string>`project_members.version+1`,
        updated_at: new Date(),
      }),
    )
    .execute()
}

async function advanceProject(tx: Tx, id: string) {
  const row = await tx
    .updateTable('projects')
    .set({
      version: sql<string>`version+1`,
      updated_at: new Date(),
    })
    .where('id', '=', id)
    .returning('version')
    .executeTakeFirstOrThrow()
  return row.version
}

export async function replaceMembers(
  tx: Tx,
  ctx: Context,
  id: string,
  version: number,
  input: ProjectReplacement,
): Promise<ProjectReplacementResult> {
  await configurable(tx, ctx, id, version)
  const checked = replacement.safeParse(input)
  if (!checked.success) throw new Problem('VALIDATION_ERROR')
  const { members, preview } = checked.data
  if (!members.some((m) => m.role === 'project_admin')) throw new Problem('CONFLICT')
  await validateMembers(tx, id, members)
  const requested = new Map(members.map((row) => [row.user_id, row.role]))
  if (preview) {
    const previous = await visibleMembers(tx, ctx, id, false)
    const retained = await tx
      .selectFrom('project_access')
      .select('user_id')
      .where('project_id', '=', id)
      .where('delegated', '=', true)
      .execute()
    const delegated = new Set(retained.map((r) => r.user_id))
    return { removed: previous.filter((row) => !requested.has(row.id) && !delegated.has(row.id)) }
  }
  const old = await tx
    .selectFrom('project_members')
    .select(['user_id', 'role'])
    .where('project_id', '=', id)
    .where('state', '=', 'ACTIVE')
    .orderBy('user_id')
    .forUpdate()
    .execute()
  const current = new Map(old.map((row) => [row.user_id, row.role]))
  const removed = old.filter((row) => !requested.has(row.user_id))
  const changed = members.filter((row) => current.get(row.user_id) !== row.role)
  if (removed.length) {
    await tx
      .updateTable('project_members')
      .set({
        state: 'DISABLED',
        updated_at: new Date(),
        version: sql<string>`version+1`,
      })
      .where('project_id', '=', id)
      .where(
        'user_id',
        'in',
        removed.map((row) => row.user_id),
      )
      .execute()
  }
  if (removed.length || changed.length) {
    await grantMembers(tx, ctx.tenant_id, id, changed)
    await requireAdministrator(tx, { projectId: id })
    const changes = [
      ...removed.map((row) => ({ user_id: row.user_id, from: row.role, to: null })),
      ...changed.map((row) => ({
        user_id: row.user_id,
        from: current.get(row.user_id) ?? null,
        to: row.role,
      })),
    ]
    await projectEvent(tx, ctx, id, await advanceProject(tx, id), 'project.members.updated', {
      roles: changes,
    })
  }
  const retainsAccess = await tx
    .selectFrom('project_access')
    .select('user_id')
    .where('project_id', '=', id)
    .where('user_id', '=', ctx.user_id)
    .executeTakeFirst()
  if (!retainsAccess) return { removed: [], access_lost: true }
  return getProject(tx, ctx, id)
}

export async function addInvitedMember(
  tx: Tx,
  tenantId: string,
  projectId: string,
  userId: string,
  projectRole: ProjectRole,
  traceId: string = randomUUID(),
): Promise<void> {
  await lockTenant(tx, tenantId)
  const project = await tx
    .selectFrom('projects')
    .select('archived_at')
    .where('id', '=', projectId)
    .forNoKeyUpdate()
    .executeTakeFirst()
  if (!project || project.archived_at) throw new Problem('NOT_FOUND')
  const checked = assignment.safeParse({ user_id: userId, role: projectRole })
  if (!checked.success) throw new Problem('VALIDATION_ERROR')
  await validateMembers(tx, projectId, [checked.data])
  const existing = await tx
    .selectFrom('project_members')
    .select('role')
    .where('project_id', '=', projectId)
    .where('user_id', '=', userId)
    .where('state', '=', 'ACTIVE')
    .executeTakeFirst()
  if (existing) {
    if (existing.role !== projectRole) throw new Problem('CONFLICT')
    return
  }
  await grantMembers(tx, tenantId, projectId, [checked.data])
  const ctx = { tenant_id: tenantId, user_id: userId, trace_id: traceId }
  await projectEvent(
    tx,
    ctx,
    projectId,
    await advanceProject(tx, projectId),
    'project.member.invited',
    { roles: [{ user_id: userId, from: null, to: projectRole }] },
    userId,
  )
}
