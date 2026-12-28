import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { z } from 'zod'
import type { Tx } from '../../db/src/index.js'
import type { newProject, schemeQuery } from '../../contracts/src/projects.js'
import { projectTemplate } from '../../contracts/src/projects.js'
import type { BoardKind, ProjectTemplate } from '../../contracts/src/templates.js'
import type { FieldKind } from '../../contracts/src/fields.js'
import { projectViews, type ProjectView } from '../../contracts/src/navigation.js'
import type { Category } from '../../contracts/src/types.js'
import { classic, preset, type Preset } from './workflow-presets.js'
import { requireManager, type Context } from './context.js'
import { storeDefinition } from './field-admin.js'
import { busyProject } from './job-store.js'
import { paging } from './members.js'
import { projectVisible } from './permissions.js'
import { invalid, Problem } from './errors.js'

type FormField = readonly [string, FieldKind, boolean?, (readonly string[])?]
type Template = {
  board: BoardKind
  start?: ProjectView
  process?: Preset
  types?: string[]
  customType?: [string, string, string]
  form?: { type: string; fields: FormField[] }
}
const simple: Preset = {
  code: 'SIMPLE',
  name: 'Простой',
  name_en: 'Simple',
  initial: 'TODO',
  statuses: [
    ['TODO', 'Открыта', 'Open', 'TODO'],
    ['DOING', 'В работе', 'In progress', 'IN_PROGRESS'],
    ['DONE', 'Готова', 'Done', 'DONE'],
  ],
  arcs: [
    ['TODO', 'DOING', 'Начать работу', 'Start'],
    ['DOING', 'TODO', 'Вернуть в открытые', 'Stop'],
    ['DOING', 'DONE', 'Завершить', 'Complete'],
    ['DONE', 'TODO', 'Открыть снова', 'Reopen'],
  ],
}
const service: Preset = {
  code: 'SERVICE',
  name: 'Обслуживание клиентов',
  name_en: 'Customer service',
  initial: 'OPEN',
  statuses: [
    ['OPEN', 'Открыта', 'Open', 'TODO'],
    ['IN_PROGRESS', 'В работе', 'In progress', 'IN_PROGRESS'],
    ['WAITING_CUSTOMER', 'Ожидает клиента', 'Waiting for customer', 'IN_PROGRESS'],
    ['RESOLVED', 'Решена', 'Resolved', 'DONE'],
  ],
  arcs: [
    ['OPEN', 'IN_PROGRESS', 'Начать работу', 'Start'],
    ['OPEN', 'WAITING_CUSTOMER', 'Запросить уточнение', 'Ask customer'],
    ['OPEN', 'RESOLVED', 'Решить', 'Resolve'],
    ['IN_PROGRESS', 'WAITING_CUSTOMER', 'Запросить уточнение', 'Ask customer'],
    ['WAITING_CUSTOMER', 'IN_PROGRESS', 'Продолжить работу', 'Resume'],
    ['IN_PROGRESS', 'RESOLVED', 'Решить', 'Resolve'],
    ['WAITING_CUSTOMER', 'RESOLVED', 'Решить', 'Resolve'],
    ['RESOLVED', 'OPEN', 'Открыть снова', 'Reopen'],
  ],
}
const marketing: Preset = {
  code: 'MARKETING',
  name: 'Маркетинг',
  name_en: 'Marketing',
  initial: 'BRIEF',
  statuses: [
    ['BRIEF', 'Бриф', 'Brief', 'TODO'],
    ['PRODUCING', 'Подготовка', 'Production', 'IN_PROGRESS'],
    ['APPROVAL', 'На согласовании', 'Approval', 'IN_PROGRESS'],
    ['PUBLISHED', 'Опубликовано', 'Published', 'DONE'],
  ],
  arcs: [
    ['BRIEF', 'PRODUCING', 'Начать подготовку', 'Start production'],
    ['PRODUCING', 'BRIEF', 'Уточнить бриф', 'Revise brief'],
    ['PRODUCING', 'APPROVAL', 'На согласование', 'Submit for approval'],
    ['APPROVAL', 'PRODUCING', 'На доработку', 'Revise'],
    ['APPROVAL', 'PUBLISHED', 'Опубликовать', 'Publish'],
    ['PUBLISHED', 'BRIEF', 'Запустить снова', 'Relaunch'],
  ],
}
const recruiting: Preset = {
  code: 'RECRUITING',
  name: 'Подбор персонала',
  name_en: 'Recruiting',
  initial: 'APPLICATION',
  statuses: [
    ['APPLICATION', 'Отклик', 'Application', 'TODO'],
    ['INTERVIEW', 'Собеседование', 'Interview', 'IN_PROGRESS'],
    ['OFFER', 'Предложение', 'Offer', 'IN_PROGRESS'],
    ['HIRED', 'Принят', 'Hired', 'DONE'],
    ['DECLINED', 'Отказ', 'Declined', 'DONE'],
  ],
  arcs: [
    ['APPLICATION', 'INTERVIEW', 'Пригласить на собеседование', 'Invite for interview'],
    ['APPLICATION', 'DECLINED', 'Отклонить отклик', 'Decline application'],
    ['INTERVIEW', 'OFFER', 'Сделать предложение', 'Make an offer'],
    ['INTERVIEW', 'DECLINED', 'Отказать', 'Decline'],
    ['OFFER', 'HIRED', 'Принять на работу', 'Hire'],
    ['OFFER', 'DECLINED', 'Зафиксировать отказ', 'Record refusal'],
    ['HIRED', 'APPLICATION', 'Открыть снова', 'Reopen'],
    ['DECLINED', 'APPLICATION', 'Пересмотреть', 'Reconsider'],
  ],
}
const procurement: Preset = {
  code: 'PROCUREMENT',
  name: 'Закупки',
  name_en: 'Procurement',
  initial: 'REQUESTED',
  statuses: [
    ['REQUESTED', 'Заявка', 'Requested', 'TODO'],
    ['APPROVAL', 'На согласовании', 'Approval', 'IN_PROGRESS'],
    ['ORDERED', 'Заказано', 'Ordered', 'IN_PROGRESS'],
    ['RECEIVED', 'Получено', 'Received', 'DONE'],
    ['DECLINED', 'Отказ', 'Declined', 'DONE'],
  ],
  arcs: [
    ['REQUESTED', 'APPROVAL', 'На согласование', 'Submit for approval'],
    ['APPROVAL', 'REQUESTED', 'Уточнить заявку', 'Revise request'],
    ['APPROVAL', 'ORDERED', 'Оформить заказ', 'Place order'],
    ['APPROVAL', 'DECLINED', 'Отклонить', 'Decline'],
    ['ORDERED', 'RECEIVED', 'Подтвердить получение', 'Confirm receipt'],
    ['RECEIVED', 'REQUESTED', 'Открыть снова', 'Reopen'],
    ['DECLINED', 'REQUESTED', 'Изменить заявку', 'Resubmit'],
  ],
}

// The template provisions a project once. Runtime forms, permissions, navigation
// and column mappings always read the stored rows, never the seed data.
export const presets: Record<ProjectTemplate, Template> = {
  STANDARD: { board: 'BASIC' },
  DISCOVERY: {
    board: 'KANBAN',
    start: 'summary',
    process: simple,
    types: ['EPIC', 'STORY', 'TASK', 'SUBTASK'],
  },
  SERVICE: { board: 'KANBAN', start: 'board', process: service, types: ['TASK', 'BUG', 'SUBTASK'] },
  CLASSIC: { board: 'BASIC', process: classic },
  BLANK: { board: 'BASIC', start: 'summary', process: simple, types: ['TASK'] },
  SCRUM: {
    board: 'SCRUM',
    start: 'board',
    form: { type: 'STORY', fields: [['Критерии приёмки', 'LONG_TEXT']] },
  },
  KANBAN: {
    board: 'KANBAN',
    start: 'board',
    types: ['TASK', 'BUG', 'SUBTASK'],
    form: {
      type: 'TASK',
      fields: [['Класс обслуживания', 'SINGLE_SELECT', false, ['Обычный', 'Срочный', 'Фиксированная дата']]],
    },
  },
  MARKETING: {
    board: 'KANBAN',
    start: 'board',
    process: marketing,
    types: ['SUBTASK'],
    customType: ['CAMPAIGN', 'Кампания', 'Campaign'],
    form: {
      type: 'CAMPAIGN',
      fields: [
        ['Канал', 'MULTI_SELECT', false, ['Почта', 'Сайт', 'Социальные сети', 'Мероприятия']],
        ['Дата публикации', 'DATE'],
      ],
    },
  },
  RECRUITING: {
    board: 'KANBAN',
    start: 'list',
    process: recruiting,
    types: ['SUBTASK'],
    customType: ['CANDIDATE', 'Кандидат', 'Candidate'],
    form: {
      type: 'CANDIDATE',
      fields: [
        ['Вакансия', 'TEXT'],
        ['Собеседование', 'DATETIME'],
      ],
    },
  },
  PROCUREMENT: {
    board: 'KANBAN',
    start: 'list',
    process: procurement,
    types: ['SUBTASK'],
    customType: ['PURCHASE', 'Закупка', 'Purchase'],
    form: {
      type: 'PURCHASE',
      fields: [
        ['Сумма', 'NUMBER', true],
        ['Валюта', 'SINGLE_SELECT', true, ['RUB', 'USD', 'EUR', 'CNY', 'KZT', 'BYN']],
        ['Согласующий', 'USER', true],
      ],
    },
  },
}
export const typeCodes = Object.values(presets).flatMap((t) => (t.customType ? [t.customType[0]] : []))
export const statusCodes = Object.values(presets).flatMap(
  (t) => t.process?.statuses.map(([code]) => code) ?? [],
)

type Stock = {
  types: { id: string; code: string }[]
  statuses: { id: string; category: Category }[]
  workflow_version_id: string
}
type Input = z.infer<typeof newProject>

function available(tx: Tx, ctx: Context) {
  return tx
    .selectFrom('schemes as s')
    .innerJoin('scheme_versions as v', 'v.scheme_id', 's.id')
    .innerJoin('projects as p', 'p.scheme_id', 's.id')
    .innerJoin('boards as b', 'b.home_project_id', 'p.id')
    .where('b.is_primary', '=', true)
    .where('s.active', '=', true)
    .where('v.state', '=', 'PUBLISHED')
    .where(projectVisible(ctx, 'p', true))
    .select([
      's.id',
      's.name',
      's.management_mode',
      'v.revision',
      'v.id as revision_id',
      'v.graph',
      'p.template',
      'p.kind',
      'p.id as project_id',
      'b.id as board_id',
    ])
    .distinctOn('s.id')
    .orderBy('s.id')
    .orderBy('p.id')
}

export async function listSchemes(tx: Tx, ctx: Context, secret: string, params: z.infer<typeof schemeQuery>) {
  requireManager(ctx)
  const page = paging(ctx, secret, 'schemes', params)
  const last = page.position<{ name: string; id: string }>()
  let rows = tx
    .selectFrom(available(tx, ctx).as('r'))
    .select(['id', 'name', 'management_mode', 'revision', 'template', 'kind'])
  if (params.management_mode) rows = rows.where('management_mode', '=', params.management_mode)
  if (last) rows = rows.where(sql<boolean>`(name,id)>(${last.name},${last.id}::uuid)`)
  const result = await rows
    .orderBy('name')
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    result.map((r) => ({ ...r, template: projectTemplate.parse(r.template) })),
    (r) => ({ name: r.name, id: r.id }),
  )
}

async function shared(tx: Tx, ctx: Context, input: Input) {
  const scheme = await available(tx, ctx)
    .where('s.id', '=', input.scheme_id!)
    .where('s.management_mode', '=', 'COMPANY')
    .executeTakeFirst()
  if (!scheme) throw new Problem('NOT_FOUND')
  await busyProject(tx, [scheme.project_id], 'publish')
  if (scheme.kind !== input.kind || scheme.template !== input.template) invalid('scheme_id', 'INCOMPATIBLE')
  const types = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 't.id', 'b.type_id')
    .where('b.project_id', '=', scheme.project_id)
    .where('b.active', '=', true)
    .where('b.scheme_version_id', '=', scheme.revision_id)
    .where('t.active', '=', true)
    .select(['t.id', 't.code', 'b.workflow_version_id'])
    .execute()
  const statuses = await tx
    .selectFrom('project_statuses as b')
    .innerJoin('statuses as s', 's.id', 'b.status_id')
    .where('b.project_id', '=', scheme.project_id)
    .where('s.active', '=', true)
    .select(['s.id', 's.category'])
    .execute()
  if (!types.length || !statuses.length) throw new Problem('CONFLICT')
  // Newly attached boards must follow the published column mapping even
  // when an open status was placed in a different non-final column.
  const layout = scheme.graph?.states.map((s) => ({ id: s.status_id, category: s.column })) ?? statuses
  return { id: scheme.id, revision_id: scheme.revision_id, types, statuses: layout }
}

export async function prepareScheme(tx: Tx, ctx: Context, input: Input, stock: Stock) {
  const { tenant_id } = ctx
  const management_mode = input.management_mode ?? 'TEAM'
  if (management_mode === 'COMPANY') requireManager(ctx)
  if (input.scheme_id) {
    if (management_mode !== 'COMPANY') invalid('scheme_id', 'COMPANY_ONLY')
    return shared(tx, ctx, input)
  }
  const config = presets[input.template]
  const catalog = config.process ? await preset(tx, tenant_id, config.process) : stock
  const selected = stock.types.filter((t) => !config.types || config.types.includes(t.code))
  if (config.customType) {
    const [code, name, name_en] = config.customType
    await tx
      .insertInto('issue_types')
      .values({ tenant_id, code, name, name_en, position: 0, level: 0, parent_levels: [] })
      .onConflict((c) => c.columns(['tenant_id', 'code']).doNothing())
      .execute()
    const type = await tx
      .selectFrom('issue_types')
      .select(['id', 'code'])
      .where('code', '=', code)
      .where('active', '=', true)
      .where('level', '=', 0)
      .executeTakeFirst()
    if (!type) throw new Problem('CONFLICT')
    selected.push(type)
  }
  const scheme = await tx
    .insertInto('schemes')
    .values({ tenant_id, name: input.name, management_mode })
    .returning('id')
    .executeTakeFirstOrThrow()
  const revision = await tx
    .insertInto('scheme_versions')
    .values({ tenant_id, scheme_id: scheme.id, state: 'PUBLISHED' })
    .returning('id')
    .executeTakeFirstOrThrow()
  return {
    id: scheme.id,
    revision_id: revision.id,
    types: selected.map((t) => ({ ...t, workflow_version_id: catalog.workflow_version_id })),
    statuses: catalog.statuses,
  }
}

export function templateSettings(template: ProjectTemplate) {
  const start_view = presets[template].start
  return start_view
    ? { start_view, tabs: [start_view, ...projectViews.filter((v) => v !== start_view)] }
    : undefined
}

export async function installForm(
  tx: Tx,
  ctx: Context,
  project_id: string,
  template: ProjectTemplate,
  types: Stock['types'],
) {
  const { tenant_id } = ctx
  if (template === 'RECRUITING') {
    const level = await tx
      .insertInto('security_levels')
      .values({ tenant_id, project_id, name: 'Кадровая служба' })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('security_level_members')
      .values({ tenant_id, level_id: level.id, role: 'project_admin', group_id: null, user_id: null })
      .execute()
    await tx
      .updateTable('projects')
      .set({ default_security_level_id: level.id })
      .where('id', '=', project_id)
      .execute()
  }
  const form = presets[template].form
  if (!form) return
  const type = types.find((t) => t.code === form.type)
  if (!type) throw new Problem('CONFLICT')
  for (const [position, [name, kind, required = false, options = []]] of form.fields.entries()) {
    await storeDefinition(
      tx,
      ctx,
      {
        project_id,
        id: randomUUID(),
        name,
        kind,
        version: 1,
        active: true,
        read_roles: ['project_admin', 'member', 'agent', 'viewer'],
        write_roles: ['project_admin', 'member', 'agent'],
        contexts: [
          {
            project_id: null,
            type_id: type.id,
            default_value: null,
            screens: [
              { operation: 'CREATE', position, required },
              { operation: 'EDIT', position, required },
              { operation: 'VIEW', position, required: false },
            ],
          },
        ],
        options: options.map((name) => ({ name, id: randomUUID(), active: true })),
      },
      undefined,
      true,
    )
  }
}
