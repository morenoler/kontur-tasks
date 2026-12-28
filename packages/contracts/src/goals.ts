import { z } from 'zod'
import {
  dateTime,
  errorCase,
  exampleId as uid,
  id,
  pageOf,
  pageQuery,
  tenant,
  version,
  type Operation,
} from './base.js'

const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !v.includes('\0'))
const day = z.iso.date().refine((v) => !v.startsWith('0000-'))
const unique = (values: string[]) => new Set(values.map((v) => v.toLowerCase())).size === values.length
const members = z.array(id).max(500).refine(unique)
const teamInput = z.strictObject({
  name: text(160),
  description: text(4000, 0).optional(),
  owner_id: id.optional(),
  member_ids: members.optional(),
  board_id: id.nullable().optional(),
})
const teamPatch = teamInput.partial().refine((p) => Object.keys(p).length > 0)
const team = teamInput.required().extend({ id, version, can_edit: z.boolean() })
const state = z.enum(['ON_TRACK', 'AT_RISK', 'OFF_TRACK', 'DONE'])
const number = z.number().min(-1e15).max(1e15).nullable()
const labels = z.array(text(100)).max(50).refine(unique)
const goalInput = z.strictObject({
  name: text(255),
  description: text(4000, 0).optional(),
  owner_id: id.optional(),
  team_id: id.nullable().optional(),
  start_date: day,
  end_date: day,
  labels: labels.optional(),
  state: state.optional(),
  unit: text(40).nullable().optional(),
  baseline: number.optional(),
  target: number.optional(),
  current: number.optional(),
})
const goalPatch = goalInput.partial().refine((p) => Object.keys(p).length > 0)
const linkInput = z.strictObject({
  kind: z.enum(['PROJECT', 'EPIC', 'ISSUE']),
  target_id: id,
  primary: z.boolean().optional(),
  sync_name: z.boolean().optional(),
  sync_dates: z.boolean().optional(),
  sync_labels: z.boolean().optional(),
})
const link = linkInput.required().extend({ id, key: z.string(), name: z.string() })
const goal = z.strictObject({
  id,
  version,
  name: z.string(),
  description: z.string(),
  owner_id: id,
  team_id: id.nullable(),
  start_date: day,
  end_date: day,
  labels: z.array(z.string()),
  state,
  unit: z.string().nullable(),
  baseline: number,
  target: number,
  current: number,
  progress: z.number().nullable(),
  display_percent: z.number().min(0).max(100).nullable(),
  links: z.array(link),
  subscribed: z.boolean(),
  can_edit: z.boolean(),
})
const goalList = pageQuery.extend({ team_id: id.optional() })
const links = z.strictObject({ links: z.array(linkInput).max(100) })
const updateInput = z.strictObject({ body: text(8000), state: state.optional(), current: number.optional() })
const update = z.strictObject({
  id,
  goal_id: id,
  goal_version: version,
  author_id: id,
  body: z.string(),
  created_at: dateTime,
  state,
  current: number,
  links: z.array(link),
})
const subscription = z.strictObject({ subscribed: z.boolean() })
const read = z.strictObject({ read: z.boolean() })
const notice = read.extend({ id, version, update })
const feed = pageQuery.extend({ unread_only: z.enum(['true', 'false']).optional() })
export type TeamInput = z.infer<typeof teamInput>
export type Team = z.infer<typeof team>
export type GoalInput = z.infer<typeof goalInput>
export type Goal = z.infer<typeof goal>
export type GoalLink = z.infer<typeof link>
export type GoalLinkInput = z.infer<typeof linkInput>
export type GoalUpdateInput = z.infer<typeof updateInput>
export type GoalUpdate = z.infer<typeof update>
export type GoalNotice = z.infer<typeof notice>
const teams = tenant + '/teams',
  teamPath = teams + '/{id}',
  goals = tenant + '/goals',
  goalPath = goals + '/{id}'
const changes = goalPath + '/updates',
  inbox = tenant + '/goal-updates'
const sample: Team = {
  id: uid,
  version: 1,
  name: 'Команда оплаты',
  description: 'Работа с оплатой',
  owner_id: uid,
  member_ids: [uid],
  board_id: null,
  can_edit: true,
}
const input: GoalInput = {
  name: 'Сократить время обработки',
  start_date: '2027-01-01',
  end_date: '2027-03-31',
  unit: 'мин',
  baseline: 30,
  target: 10,
  current: 20,
}
const card: Goal = {
  ...input,
  id: uid,
  version: 1,
  owner_id: uid,
  description: '',
  team_id: null,
  state: 'ON_TRACK',
  labels: [],
  unit: 'мин',
  baseline: 30,
  target: 10,
  current: 20,
  progress: 0.5,
  display_percent: 50,
  links: [],
  subscribed: false,
  can_edit: true,
}
const example: GoalUpdate = {
  id: uid,
  goal_id: uid,
  goal_version: 2,
  author_id: uid,
  body: 'Обработка занимает 18 минут',
  current: 18,
  state: 'ON_TRACK',
  created_at: '2027-02-01T10:00:00Z',
  links: [],
}
const page = (item?: unknown) => ({ data: item ? [item] : [], has_more: false, next_cursor: null })
const scope = 'organization'
const stale = errorCase(412, 'STALE_VERSION'),
  missing = errorCase(404, 'NOT_FOUND'),
  denied = errorCase(403, 'FORBIDDEN')
export const goalOperations: Operation[] = [
  {
    id: 'team.list',
    scope,
    method: 'GET',
    path: teams,
    summary: 'Список команд организации',
    query: pageQuery,
    response: pageOf(team),
    examples: [{ result: page(sample) }, { result: page() }],
  },
  {
    id: 'team.create',
    scope,
    method: 'POST',
    path: teams,
    summary: 'Создать команду',
    request: teamInput,
    status: 201,
    response: team,
    examples: [{ body: { name: sample.name, description: sample.description }, result: sample }, denied],
  },
  {
    id: 'team.get',
    scope,
    method: 'GET',
    path: teamPath,
    summary: 'Состав команды и доступная доска',
    response: team,
    examples: [{ result: sample }, missing],
  },
  {
    id: 'team.update',
    scope,
    method: 'PATCH',
    path: teamPath,
    match: true,
    summary: 'Изменить команду и её состав',
    request: teamPatch,
    response: team,
    examples: [{ body: { name: 'Кассы' }, result: { ...sample, name: 'Кассы', version: 2 } }, stale],
  },
  {
    id: 'goal.list',
    scope,
    method: 'GET',
    path: goals,
    summary: 'Доступные цели организации или команды',
    query: goalList,
    response: pageOf(goal),
    examples: [{ result: page(card) }, { query: { team_id: uid }, result: page() }],
  },
  {
    id: 'goal.create',
    scope,
    method: 'POST',
    path: goals,
    summary: 'Поставить цель',
    request: goalInput,
    status: 201,
    response: goal,
    examples: [{ body: input, result: card }, denied],
  },
  {
    id: 'goal.get',
    scope,
    method: 'GET',
    path: goalPath,
    summary: 'Цель, прогресс и доступные ссылки',
    response: goal,
    examples: [{ result: card }, missing],
  },
  {
    id: 'goal.update',
    scope,
    method: 'PATCH',
    path: goalPath,
    match: true,
    summary: 'Изменить цель',
    request: goalPatch,
    response: goal,
    examples: [{ body: { state: 'AT_RISK' }, result: { ...card, state: 'AT_RISK', version: 2 } }, stale],
  },
  {
    id: 'goal.links',
    scope,
    method: 'PUT',
    path: goalPath + '/links',
    match: true,
    summary: 'Указать связи и синхронизацию с главным эпиком',
    request: links,
    response: goal,
    examples: [{ body: { links: [] }, result: { ...card, version: 2 } }, stale],
  },
  {
    id: 'goal.updates',
    scope,
    method: 'GET',
    path: changes,
    summary: 'Хронология обновлений цели',
    query: pageQuery,
    response: pageOf(update),
    examples: [{ result: page(example) }, { result: page() }],
  },
  {
    id: 'goal.post',
    scope,
    method: 'POST',
    path: changes,
    match: true,
    summary: 'Опубликовать обновление для подписчиков цели',
    request: updateInput,
    response: update,
    status: 201,
    examples: [{ body: { body: example.body, current: 18 }, result: example }, stale],
  },
  {
    id: 'goal.entry',
    scope,
    method: 'GET',
    path: changes + '/{update_id}',
    summary: 'Прочитать обновление цели',
    response: update,
    examples: [{ result: example }, missing],
  },
  {
    id: 'goal.subscription',
    scope,
    method: 'PUT',
    path: goalPath + '/subscription',
    summary: 'Изменить подписку на обновления цели',
    request: subscription,
    response: subscription,
    examples: [
      { body: { subscribed: true }, result: { subscribed: true } },
      { body: { subscribed: false }, result: { subscribed: false } },
    ],
  },
  {
    id: 'goal.inbox',
    scope,
    method: 'GET',
    path: inbox,
    summary: 'Мои обновления целей',
    query: feed,
    response: pageOf(notice),
    examples: [
      { result: page({ id: uid, version: 1, read: false, update: example }) },
      { query: { unread_only: 'true' }, result: page() },
    ],
  },
  {
    id: 'goal.read',
    scope,
    method: 'PATCH',
    path: inbox + '/{id}',
    match: true,
    summary: 'Отметить обновление цели прочитанным',
    request: read,
    response: notice,
    examples: [{ body: { read: true }, result: { id: uid, version: 2, read: true, update: example } }, stale],
  },
]
