import { z } from 'zod'
import {
  tenant,
  id,
  dateTime,
  version,
  pageOf,
  pageQuery,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'
import { person } from './projects.js'
import {
  changeRisks,
  changeStates,
  changeOutcomes,
  changeDecisions,
  gateReasons,
  environmentPattern,
  artifactPattern,
} from './ops-change-options.js'

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\0'))
const time = dateTime.refine((v) => Number.isFinite(Date.parse(v)) && !/\.\d{4}/.test(v))
const target = z.strictObject({
  environment: z.string().regex(environmentPattern),
  artifact_ref: z.string().regex(artifactPattern),
})
const params = target.extend({
  service_id: id,
  risk: z.enum(changeRisks),
  start_at: time,
  end_at: time,
  verification_plan: text(10000),
  rollback_plan: text(10000),
  approver_ids: z
    .array(id)
    .min(1)
    .max(2)
    .refine((ids) => new Set(ids.map((v) => v.toLowerCase())).size === ids.length),
})
const create = params.extend({ summary: text(255) })
const patch = params.partial().refine((value) => Object.keys(value).length > 0)
const list = pageQuery.extend({ service_id: id, state: z.enum(changeStates).optional() })
const vote = z.strictObject({ comment: text(2000).optional() })
const start = target.extend({ run_id: id })
const result = z.strictObject({ run_id: id, outcome: z.enum(changeOutcomes), details: text(10000) })
const gate = z.strictObject({
  allowed: z.boolean(),
  reason: z.enum(gateReasons),
  valid_until: dateTime.nullable(),
  version,
})
const voter = z.strictObject({
  user_id: id,
  name: z.string(),
  decision: z.enum(changeDecisions).nullable(),
  comment: z.string().nullable(),
  voted_at: dateTime.nullable(),
})
const summary = z.strictObject({
  id,
  version,
  project_id: id,
  issue_id: id,
  key: z.string(),
  summary: z.string(),
  service_id: id,
  author: person,
  risk: z.enum(changeRisks),
  environment: target.shape.environment,
  artifact_ref: target.shape.artifact_ref,
  start_at: dateTime,
  end_at: dateTime,
  state: z.enum(changeStates),
  round: version,
  approvals: z.int().min(0).max(2),
  required: z.int().min(1).max(2),
  can_vote: z.boolean(),
})
const change = summary.extend({
  verification_plan: z.string(),
  rollback_plan: z.string(),
  voters: z.array(voter),
  can_edit: z.boolean(),
  can_execute: z.boolean(),
  run_id: id.nullable(),
  started_at: dateTime.nullable(),
  finished_at: dateTime.nullable(),
  result: z.string().nullable(),
  updated_at: dateTime,
})
const history = params
  .omit({ approver_ids: true })
  .extend({ round: version, created_at: dateTime, voters: z.array(voter) })
export type ChangeTarget = z.infer<typeof target>
export type ChangeParameters = z.infer<typeof params>
export type NewChange = z.infer<typeof create>
export type ChangeEdit = z.infer<typeof patch>
export type ChangeQuery = z.infer<typeof list>
export type ChangeVote = z.infer<typeof vote>
export type ChangeStart = z.infer<typeof start>
export type ChangeResult = z.infer<typeof result>
export type ChangeGate = z.infer<typeof gate>
export type ChangeVoter = z.infer<typeof voter>
export type ChangeSummary = z.infer<typeof summary>
export type OpsChange = z.infer<typeof change>
export type ChangeHistory = z.infer<typeof history>

const scope = 'project',
  base = tenant + '/ops/changes',
  item = base + '/{id}'
const missing = errorCase(404, 'NOT_FOUND'),
  denied = errorCase(403, 'FORBIDDEN'),
  conflict = errorCase(409, 'CONFLICT'),
  stale = errorCase(412, 'STALE_VERSION')
const candidate = '00000000-0000-4000-8000-000000000845'
const artifact: ChangeTarget = { environment: 'prod', artifact_ref: 'shop:2.1.3' }
const request: NewChange = {
  ...artifact,
  summary: 'Обновление платёжного сервиса',
  service_id: uid,
  risk: 'MEDIUM',
  approver_ids: [candidate],
  start_at: '2027-01-21T11:00:00Z',
  end_at: '2027-01-21T12:00:00Z',
  verification_plan: 'Проверить создание заказа',
  rollback_plan: 'Восстановить предыдущую версию сервиса',
}
const member: ChangeVoter = {
  user_id: candidate,
  name: 'Иван',
  decision: null,
  comment: null,
  voted_at: null,
}
const proposed: ChangeSummary = {
  ...artifact,
  id: uid,
  version: 1,
  project_id: uid,
  issue_id: uid,
  key: 'HELP-23',
  summary: request.summary,
  service_id: uid,
  author: { id: uid, name: 'Анна' },
  risk: request.risk,
  start_at: request.start_at,
  end_at: request.end_at,
  state: 'PENDING',
  round: 1,
  approvals: 0,
  required: 1,
  can_vote: false,
}
const saved = '2027-01-20T07:15:00Z'
const pending: OpsChange = {
  ...proposed,
  verification_plan: request.verification_plan,
  rollback_plan: request.rollback_plan,
  voters: [member],
  can_edit: true,
  can_execute: false,
  run_id: null,
  started_at: null,
  finished_at: null,
  result: null,
  updated_at: saved,
}
const reserved: OpsChange = {
  ...pending,
  version: 2,
  state: 'RESERVED',
  approvals: 1,
  can_execute: true,
  can_edit: false,
  voters: [{ ...member, decision: 'APPROVE', voted_at: '2027-01-20T09:00:00Z' }],
}
const running: OpsChange = {
  ...reserved,
  state: 'RUNNING',
  version: 3,
  run_id: uid,
  started_at: request.start_at,
}
const archive: ChangeHistory = {
  ...artifact,
  round: 1,
  risk: request.risk,
  service_id: uid,
  start_at: request.start_at,
  end_at: request.end_at,
  verification_plan: request.verification_plan,
  rollback_plan: request.rollback_plan,
  created_at: saved,
  voters: [member],
}
const page = { has_more: false, next_cursor: null }
export const opsChangeOperations: Operation[] = [
  {
    id: 'opsChange.list',
    scope,
    method: 'GET',
    path: base,
    summary: 'Изменения выбранного сервиса',
    query: list,
    response: pageOf(summary),
    examples: [{ query: { service_id: uid }, result: { ...page, data: [proposed] } }, missing],
  },
  {
    id: 'opsChange.create',
    scope,
    method: 'POST',
    path: base,
    summary: 'Открыть задачу изменения с раундом согласования',
    status: 201,
    request: create,
    response: change,
    examples: [{ body: request, result: pending }, denied],
  },
  {
    id: 'opsChange.get',
    scope,
    method: 'GET',
    path: item,
    summary: 'Планы проверки и отката, голоса и результат исполнения',
    response: change,
    examples: [{ result: pending }, missing],
  },
  {
    id: 'opsChange.history',
    scope,
    method: 'GET',
    path: item + '/history',
    summary: 'Условия и голоса каждого раунда',
    query: pageQuery,
    response: pageOf(history),
    examples: [{ result: { ...page, data: [archive] } }, missing],
  },
  {
    id: 'opsChange.update',
    scope,
    method: 'PATCH',
    path: item,
    match: true,
    summary: 'Снять резерв и начать новый раунд согласования',
    request: patch,
    response: change,
    examples: [
      {
        body: { artifact_ref: 'shop:2.1.4' },
        result: { ...pending, version: 2, round: 2, artifact_ref: 'shop:2.1.4' },
      },
      stale,
    ],
  },
  {
    id: 'opsChange.approve',
    scope,
    method: 'POST',
    path: item + '/approve',
    match: true,
    summary: 'Согласовать текущий раунд и зарезервировать окно при кворуме',
    request: vote,
    response: change,
    examples: [{ body: {}, result: reserved }, conflict],
  },
  {
    id: 'opsChange.reject',
    scope,
    method: 'POST',
    path: item + '/reject',
    match: true,
    summary: 'Отклонить текущую редакцию',
    request: vote,
    response: change,
    examples: [
      {
        body: {},
        result: {
          ...pending,
          state: 'REJECTED',
          version: 2,
          voters: [{ ...member, decision: 'REJECT', voted_at: saved }],
        },
      },
      denied,
    ],
  },
  {
    id: 'opsChange.gate',
    scope,
    method: 'GET',
    path: item + '/gate',
    summary: 'Проверить допуск версии артефакта без кеширования',
    query: target,
    response: gate,
    examples: [
      {
        query: artifact,
        result: { allowed: true, reason: 'APPROVED', version: 2, valid_until: request.end_at },
      },
      { query: artifact, result: { allowed: false, reason: 'EXPIRED', version: 2, valid_until: null } },
    ],
  },
  {
    id: 'opsChange.start',
    scope,
    method: 'POST',
    path: item + '/start',
    match: true,
    summary: 'Повторно проверить допуск и зарегистрировать запуск',
    request: start,
    response: change,
    examples: [{ body: { ...artifact, run_id: uid }, result: running }, conflict],
  },
  {
    id: 'opsChange.result',
    scope,
    method: 'POST',
    path: item + '/result',
    match: true,
    summary: 'Зафиксировать результат проверки либо отката',
    request: result,
    response: change,
    examples: [
      {
        body: { run_id: uid, outcome: 'VERIFIED', details: 'Контрольный заказ создан' },
        result: {
          ...running,
          version: 4,
          state: 'VERIFIED',
          result: 'Контрольный заказ создан',
          finished_at: request.end_at,
          can_execute: false,
        },
      },
      stale,
    ],
  },
]
