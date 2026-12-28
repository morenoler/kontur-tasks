import { tenant, exampleId as id, errorCase, pageOf, pageQuery, type Operation } from './base.js'
import {
  registerSource,
  feedbackSource,
  revisionInput,
  importInput,
  audienceInput,
  inboxQuery,
  receipt,
  itemSummary,
  feedbackItem,
  signalInput,
  linkSignal,
  signalSummary,
  signalDetail,
  ideaSignalPage,
} from './feedback.js'

import { ideaCard, newIdea } from './ideas.js'
import { relatedIdeaExample } from './idea-operations.js'

const scope = 'project'
const project = tenant + '/projects/{id}/feedback'
const base = tenant + '/feedback'
const item = base + '/items/{id}'
const signals = base + '/signals'
const links = tenant + '/ideas/{id}/signals'
const invalid = errorCase(422, 'VALIDATION_ERROR')
const missing = errorCase(404, 'NOT_FOUND')
const denied = errorCase(403, 'FORBIDDEN')
const stale = errorCase(412, 'STALE_VERSION')
const empty = { data: [], next_cursor: null, has_more: false }
const created = { id, version: 1 }
const changed = { id, version: 2 }
const source = { ...created, project_id: id, name: 'Интервью', owner: { id, name: 'Анна' } }
const reader = '00000000-0000-4000-8000-000000000002'
const meta = {
  customer_id: 'customer-1',
  author: 'Ирина',
  organization_id: 'org-1',
  organization: 'Маяк',
  occurred_at: '2026-11-30T14:00:00Z',
}
const body = 'Адрес приходится вводить заново'
const revision = { ...meta, body, readers: [reader] }
const input = { ...revision, source_id: id, external_key: 'interview-1' }
const card = {
  ...created,
  ...meta,
  project_id: id,
  revision: 1,
  source,
  external_key: input.external_key,
  approved_at: null,
  created_at: meta.occurred_at,
  can_manage: true,
}
const part = { item_id: id, revision: 1, start: 0, end: 5 }
const signal = { project_id: id, title: 'Повторный ввод адреса', excerpts: [part] }
const totals = { customers: 1, organizations: 1 }
const summary = { ...created, ...totals, project_id: id, title: signal.title, created_at: meta.occurred_at }
export const feedbackOperations: Operation[] = [
  {
    id: 'feedback.sources',
    method: 'GET',
    scope,
    path: project + '/sources',
    summary: 'Доступные источники для приёма отзывов',
    query: pageQuery,
    response: pageOf(feedbackSource),
    examples: [{ result: { ...empty, data: [source] } }, missing],
  },
  {
    id: 'feedback.register',
    method: 'POST',
    scope,
    path: project + '/sources',
    summary: 'Зарегистрировать источник и его владельца',
    status: 201,
    request: registerSource,
    response: feedbackSource,
    examples: [{ body: { name: source.name, owner_id: id }, result: source }, denied],
  },
  {
    id: 'feedback.source',
    method: 'GET',
    scope,
    path: base + '/sources/{id}',
    summary: 'Карточка источника отзывов',
    response: feedbackSource,
    examples: [{ result: source }, missing],
  },
  {
    id: 'feedback.inbox',
    method: 'GET',
    scope,
    path: project + '/items',
    summary: 'Входящие отзывы с учётом подтверждённой аудитории',
    query: inboxQuery,
    response: pageOf(itemSummary),
    examples: [{ query: { status: 'PRIVATE' }, result: { ...empty, data: [card] } }, missing],
  },
  {
    id: 'feedback.import',
    method: 'POST',
    scope,
    path: project + '/items',
    summary: 'Импортировать закрытый отзыв и предложить читателей владельцу',
    status: 201,
    request: importInput,
    response: receipt,
    examples: [{ body: input, result: created }, invalid],
  },
  {
    id: 'feedback.get',
    method: 'GET',
    scope,
    path: item,
    summary: 'Прочитать разрешённую редакцию отзыва',
    response: feedbackItem,
    examples: [{ result: { ...card, body, readers: [{ id: reader, name: 'Иван' }] } }, missing],
  },
  {
    id: 'feedback.revise',
    method: 'PUT',
    scope,
    path: item,
    match: true,
    summary: 'Создать закрытую редакцию с новой аудиторией',
    request: revisionInput,
    response: receipt,
    examples: [{ body: revision, result: changed }, stale],
  },
  {
    id: 'feedback.audience',
    method: 'PUT',
    scope,
    path: item + '/audience',
    match: true,
    summary: 'Подтвердить читателей текущей редакции или закрыть отзыв',
    request: audienceInput,
    response: receipt,
    examples: [{ body: { readers: [reader], confirmed: true }, result: changed }, denied],
  },
  {
    id: 'feedback.signals',
    method: 'GET',
    scope,
    path: project + '/signals',
    summary: 'Сигналы проекта из доступных фрагментов',
    query: pageQuery,
    response: pageOf(signalSummary),
    examples: [{ result: { ...empty, data: [summary] } }, missing],
  },
  {
    id: 'feedback.createSignal',
    method: 'POST',
    scope,
    path: signals,
    status: 201,
    summary: 'Собрать сигнал из фрагментов по кодовым точкам Unicode',
    request: signalInput,
    response: receipt,
    examples: [{ body: signal, result: created }, invalid],
  },
  {
    id: 'feedback.signal',
    method: 'GET',
    scope,
    path: signals + '/{id}',
    summary: 'Прочитать разрешённые цитаты и связи сигнала',
    response: signalDetail,
    examples: [
      {
        result: {
          ...summary,
          ideas: [],
          excerpts: [{ ...part, ...meta, quote: 'Адрес', source_name: source.name }],
        },
      },
      missing,
    ],
  },
  {
    id: 'feedback.createIdea',
    method: 'POST',
    scope,
    path: signals + '/{id}/ideas',
    status: 201,
    summary: 'Создать идею и связать с доступным сигналом в одной транзакции',
    request: newIdea,
    response: ideaCard,
    examples: [relatedIdeaExample, denied],
  },
  {
    id: 'idea.signals',
    method: 'GET',
    scope,
    path: links,
    query: pageQuery,
    summary: 'Сигналы идеи и общее число уникальных доступных клиентов и организаций',
    response: ideaSignalPage,
    examples: [{ result: { ...empty, data: [summary], totals } }, missing],
  },
  {
    id: 'idea.attachSignal',
    method: 'POST',
    scope,
    path: links,
    match: true,
    summary: 'Прикрепить доступный сигнал к идее',
    request: linkSignal,
    response: receipt,
    examples: [{ body: { signal_id: id }, result: changed }, missing],
  },
  {
    id: 'idea.detachSignal',
    method: 'DELETE',
    scope,
    path: links + '/{signal_id}',
    match: true,
    summary: 'Убрать связь с сигналом, сохранив отзывы и другие связи',
    status: 204,
    examples: [{ status: 204 }, stale],
  },
]
