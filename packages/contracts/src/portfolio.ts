import { tenant, pageOf, pageQuery, errorCase, exampleId as id, type Operation } from './base.js'
import {
  programInput,
  programEdit,
  program,
  programsQuery,
  incrementQuery,
  periodInput,
  incrementInput,
  incrementCard,
  increment,
  portfolioReceipt,
  teamAnswer,
  baseline,
  answerRecord,
} from './portfolio-model.js'

const scope = 'project'
const root = tenant + '/portfolio'
const programs = root + '/programs'
const increments = root + '/increments'
const period = increments + '/{id}'
const missing = errorCase(404, 'NOT_FOUND')
const stale = errorCase(412, 'STALE_VERSION')
const denied = errorCase(403, 'FORBIDDEN')
const empty = { data: [], next_cursor: null, has_more: false }
const receipt = { id, version: 1 }
const actor = { id, name: 'Анна' }
const edit = { name: 'Покупки', manager_id: id }
const exampleProgram = {
  ...receipt,
  name: edit.name,
  goal: { id, name: 'Удержать клиентов' },
  manager: actor,
  can_edit: true,
  can_manage: true,
}
const dates = { start_date: '2027-03-01', end_date: '2027-03-31' }
const from = { scenario_id: id, scenario_version: 2, ...dates }
const input = { ...from, name: 'Март', epic_ids: [id] }
const card = {
  ...receipt,
  ...from,
  program_id: id,
  name: input.name,
  scenario_name: 'Основной',
  plan_id: id,
  baseline_no: 1,
  can_manage: true,
}
const ep = {
  issue_id: id,
  team_id: id,
  included: true,
  start_date: dates.start_date,
  due_date: '2027-03-14',
  points: 8,
  seconds: null,
  key: 'SHOP-15',
  summary: 'Адресная книга',
  team_name: 'Витрина',
}
const team = { id, name: ep.team_name }
const current = {
  ...card,
  epics: [{ ...ep, ready: true, done: false, blocked: false, blockers: [] }],
  commitments: [
    {
      ...receipt,
      team,
      baseline_no: 1,
      scenario_version: 2,
      state: 'PENDING',
      decided_by: null,
      decided_at: null,
      note: null,
      can_decide: true,
      epic_ids: [id],
    },
  ],
}
const time = '2026-12-28T08:00:00Z'
export const portfolioOperations: Operation[] = [
  {
    id: 'portfolio.programs',
    method: 'GET',
    scope,
    path: programs,
    summary: 'Программы доступных стратегических целей',
    query: programsQuery,
    response: pageOf(program),
    examples: [{ result: { ...empty, data: [exampleProgram] } }, denied],
  },
  {
    id: 'portfolio.createProgram',
    method: 'POST',
    scope,
    path: programs,
    status: 201,
    summary: 'Связать программу с целью и назначить руководителя',
    request: programInput,
    response: portfolioReceipt,
    examples: [{ body: { ...edit, goal_id: id }, result: receipt }, denied],
  },
  {
    id: 'portfolio.program',
    method: 'GET',
    scope,
    path: programs + '/{id}',
    summary: 'Данные программы и текущие полномочия',
    response: program,
    examples: [{ result: exampleProgram }, missing],
  },
  {
    id: 'portfolio.editProgram',
    method: 'PUT',
    scope,
    path: programs + '/{id}',
    match: true,
    summary: 'Переименовать программу или сменить руководителя',
    request: programEdit,
    response: portfolioReceipt,
    examples: [{ body: edit, result: { ...receipt, version: 2 } }, stale],
  },
  {
    id: 'portfolio.increments',
    method: 'GET',
    scope,
    path: increments,
    summary: 'Плановые периоды программы в пределах доступных планов',
    query: incrementQuery,
    response: pageOf(incrementCard),
    examples: [{ query: { program_id: id }, result: { ...empty, data: [card] } }, missing],
  },
  {
    id: 'portfolio.createIncrement',
    method: 'POST',
    scope,
    path: increments,
    status: 201,
    summary: 'Выбрать эпики сценария и сохранить базовый план периода',
    request: incrementInput,
    response: portfolioReceipt,
    examples: [{ body: { ...input, program_id: id }, result: receipt }, stale],
  },
  {
    id: 'portfolio.increment',
    method: 'GET',
    scope,
    path: period,
    summary: 'Эпики, видимые блокирующие работы и решения команд',
    response: increment,
    examples: [{ result: current }, missing],
  },
  {
    id: 'portfolio.editIncrement',
    method: 'PUT',
    scope,
    path: period,
    match: true,
    summary: 'Обновить период и запросить решения затронутых команд',
    request: periodInput,
    response: portfolioReceipt,
    examples: [{ body: input, result: { ...receipt, version: 2 } }, stale],
  },
  {
    id: 'portfolio.commit',
    method: 'POST',
    scope,
    path: period + '/commitments',
    match: true,
    summary: 'Ответ руководителя команды с If-Match версии её обязательства',
    request: teamAnswer,
    response: portfolioReceipt,
    examples: [{ body: { team_id: id, decision: 'CONFIRMED' }, result: { ...receipt, version: 2 } }, stale],
  },
  {
    id: 'portfolio.baselines',
    method: 'GET',
    scope,
    path: period + '/baselines',
    summary: 'История базовых версий с доступными эпиками',
    query: pageQuery,
    response: pageOf(baseline),
    examples: [
      {
        result: {
          ...empty,
          data: [{ id, ...from, baseline_no: 1, created_at: time, author: actor, epics: [ep] }],
        },
      },
      missing,
    ],
  },
  {
    id: 'portfolio.answers',
    method: 'GET',
    scope,
    path: period + '/answers',
    summary: 'История ответов на обязательства с доступным составом',
    query: pageQuery,
    response: pageOf(answerRecord),
    examples: [
      {
        result: {
          ...empty,
          data: [
            { id, team, baseline_no: 1, decision: 'CONFIRMED', author: actor, decided_at: time, note: null },
          ],
        },
      },
      missing,
    ],
  },
]
