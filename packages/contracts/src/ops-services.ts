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
import { person } from './projects.js'
import { serviceCriticality, escalationResults, escalationSteps, defaultEscalation } from './ops-options.js'
export type { ServiceCriticality, EscalationStep } from './ops-options.js'

const name = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((v) => !v.includes('\0'))
const delay = z.int().positive().max(2147483647)
const policy = z
  .strictObject({ backup_id: id, backup_after_seconds: delay, owner_after_seconds: delay })
  .refine((p) => p.backup_after_seconds < p.owner_after_seconds)
const serviceInput = z.strictObject({
  project_id: id,
  name,
  criticality: z.enum(serviceCriticality),
  team_id: id,
  owner_id: id,
  dependency_ids: z
    .array(id)
    .max(500)
    .refine((rows) => new Set(rows.map((v) => v.toLowerCase())).size === rows.length),
  escalation: policy,
})
const service = serviceInput.extend({
  id,
  version,
  owner_name: z.string(),
  team_name: z.string(),
  backup_name: z.string(),
  can_manage: z.boolean(),
  can_respond: z.boolean(),
})
const serviceQuery = pageQuery.extend({ project_id: id.optional() })
const list = pageOf(service).extend({ can_manage: z.boolean() })
const impact = pageOf(service).extend({ root_id: id })
const responders = pageQuery.extend({ project_id: id, team_id: id.optional() })
const shiftInput = z.strictObject({
  user_id: id,
  start_at: dateTime,
  end_at: dateTime,
  time_zone: name,
  override: z.boolean(),
})
const shift = shiftInput.extend({ id, version, team_id: id, user_name: z.string() })
const shiftQuery = pageQuery.extend({ from: dateTime.optional(), to: dateTime.optional() })
const shifts = pageOf(shift).extend({ can_manage: z.boolean() })
const dutyQuery = z.strictObject({ at: dateTime.optional() })
const duty = z.strictObject({
  at: dateTime,
  shift: shift.nullable(),
  responder: person.nullable(),
  fallback: z.boolean(),
})
const escalation = z.strictObject({
  id,
  step: z.enum(escalationSteps),
  recipient_id: id.nullable(),
  recipient_name: z.string().nullable(),
  channel: z.literal('IN_APP'),
  result: z.enum(escalationResults),
  scheduled_at: dateTime,
  sent_at: dateTime.nullable(),
})
const escalations = z.strictObject({ incident_id: id, data: z.array(escalation) })
export type OpsServiceInput = z.infer<typeof serviceInput>
export type OpsService = z.infer<typeof service>
export type OpsServiceQuery = z.infer<typeof serviceQuery>
export type OpsServiceList = z.infer<typeof list>
export type OpsImpact = z.infer<typeof impact>
export type OpsResponderQuery = z.infer<typeof responders>
export type OnCallShiftInput = z.infer<typeof shiftInput>
export type OnCallShift = z.infer<typeof shift>
export type OnCallQuery = z.infer<typeof shiftQuery>
export type OnCallShifts = z.infer<typeof shifts>
export type OnCallDuty = z.infer<typeof duty>
export type IncidentEscalation = z.infer<typeof escalation>
export type IncidentEscalations = z.infer<typeof escalations>
export type EscalationPolicy = z.infer<typeof policy>

const base = tenant + '/ops',
  register = base + '/services',
  item = register + '/{id}',
  schedule = item + '/shifts',
  shiftPath = schedule + '/{shift_id}'
const scope = 'project',
  missing = errorCase(404, 'NOT_FOUND'),
  forbidden = errorCase(403, 'FORBIDDEN'),
  stale = errorCase(412, 'STALE_VERSION'),
  overlap = errorCase(409, 'CONFLICT')
const page = { has_more: false, next_cursor: null }
const input: OpsServiceInput = {
  project_id: uid,
  name: 'Приём платежей',
  criticality: 'HIGH',
  owner_id: uid,
  team_id: uid,
  dependency_ids: [],
  escalation: { backup_id: uid, ...defaultEscalation },
}
const example: OpsService = {
  ...input,
  id: uid,
  version: 1,
  owner_name: 'Анна',
  team_name: 'Поддержка',
  backup_name: 'Анна',
  can_manage: true,
  can_respond: true,
}
const time: OnCallShiftInput = {
  user_id: uid,
  start_at: '2027-01-11T09:00:00Z',
  end_at: '2027-01-11T15:00:00Z',
  time_zone: 'UTC',
  override: false,
}
const shiftSample: OnCallShift = { ...time, id: uid, version: 1, team_id: uid, user_name: 'Анна' }
export const opsServiceOperations: Operation[] = [
  {
    id: 'opsService.list',
    method: 'GET',
    scope,
    path: register,
    summary: 'Реестр доступных сервисов',
    query: serviceQuery,
    response: list,
    examples: [
      { query: { project_id: uid }, result: { ...page, data: [example], can_manage: true } },
      forbidden,
    ],
  },
  {
    id: 'opsService.get',
    method: 'GET',
    scope,
    path: item,
    summary: 'Сервис, зависимости и порядок эскалации',
    response: service,
    examples: [{ result: example }, missing],
  },
  {
    id: 'opsService.create',
    method: 'POST',
    scope,
    path: register,
    summary: 'Зарегистрировать сервис',
    request: serviceInput,
    status: 201,
    response: service,
    examples: [{ body: input, result: example }, forbidden],
  },
  {
    id: 'opsService.update',
    method: 'PUT',
    scope,
    path: item,
    summary: 'Обновить сервис, зависимости и порядок эскалации',
    match: true,
    request: serviceInput,
    response: service,
    examples: [{ body: input, result: { ...example, version: 2 } }, stale],
  },
  {
    id: 'opsService.impact',
    method: 'GET',
    scope,
    path: item + '/impact',
    summary: 'Доступные сервисы, затронутые отказом',
    query: pageQuery,
    response: impact,
    examples: [{ result: { ...page, data: [example], root_id: uid } }, missing],
  },
  {
    id: 'opsService.responders',
    method: 'GET',
    scope,
    path: base + '/responders',
    summary: 'Участники с правом отвечать на инциденты',
    query: responders,
    response: pageOf(person),
    examples: [
      { query: { project_id: uid }, result: { ...page, data: [{ id: uid, name: 'Анна' }] } },
      forbidden,
    ],
  },
  {
    id: 'opsService.shifts',
    method: 'GET',
    scope,
    path: schedule,
    summary: 'Расписание дежурств команды сервиса',
    query: shiftQuery,
    response: shifts,
    examples: [{ result: { ...page, data: [shiftSample], can_manage: true } }, missing],
  },
  {
    id: 'opsService.addShift',
    method: 'POST',
    scope,
    path: schedule,
    summary: 'Назначить смену или замену',
    status: 201,
    request: shiftInput,
    response: shift,
    examples: [{ body: time, result: shiftSample }, overlap],
  },
  {
    id: 'opsService.editShift',
    method: 'PUT',
    scope,
    path: shiftPath,
    summary: 'Перенести смену или назначить другого сотрудника',
    match: true,
    request: shiftInput,
    response: shift,
    examples: [{ body: time, result: { ...shiftSample, version: 2 } }, stale],
  },
  {
    id: 'opsService.deleteShift',
    method: 'DELETE',
    scope,
    path: shiftPath,
    summary: 'Отменить смену',
    match: true,
    status: 204,
    examples: [{ status: 204 }, stale],
  },
  {
    id: 'opsService.duty',
    method: 'GET',
    scope,
    path: item + '/duty',
    summary: 'Определить дежурного с учётом замены',
    query: dutyQuery,
    response: duty,
    examples: [
      {
        query: { at: time.start_at },
        result: {
          at: time.start_at,
          shift: shiftSample,
          responder: { id: uid, name: 'Анна' },
          fallback: false,
        },
      },
      missing,
    ],
  },
  {
    id: 'opsService.escalations',
    method: 'GET',
    scope: 'issue',
    path: base + '/incidents/{id}/escalations',
    summary: 'Журнал вызовов дежурных по инциденту',
    response: escalations,
    examples: [{ result: { incident_id: uid, data: [] } }, missing],
  },
]
