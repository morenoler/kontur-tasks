import { z } from 'zod'
import { devInput } from './development.js'
import { providers } from './integration-options.js'
import { id, version, tenant, exampleId, errorCase, pageQuery, pageOf, type Operation } from './base.js'
import { newIssue, changeStatus } from './issues.js'

const text = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((v) => !v.includes('\0'))
const url = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine((v) => {
    const target = new URL(v)
    return !target.username && !target.password && !target.port
  })
const chat = z.enum(['SLACK', 'TEAMS'])
const exposed = z.enum(['SLACK', 'TEAMS', 'CONFLUENCE', 'SHEETS'])
export const serviceChoice = z.strictObject({
  id,
  name: text,
  provider: exposed,
  can_notify: z.boolean(),
  can_link: z.boolean(),
  can_write: z.boolean(),
})
export const userMapping = z.strictObject({ external_id: text, user_id: id, source_revision: version })
const mapping = userMapping.extend({ id, version })
export const linkInput = z.strictObject({ connection_id: id, external_id: text, url, title: text })
const link = linkInput.extend({
  id,
  provider: z.enum(['SLACK', 'TEAMS', 'CONFLUENCE']),
  kind: z.enum(['PAGE', 'MESSAGE']),
  version,
})
export const notifyChat = z.strictObject({
  connection_id: id,
  destination: z.string().regex(/^[A-Za-z0-9.:@_-]{1,255}$/),
})
const proposal = z.strictObject({
  id,
  version,
  provider: chat,
  project_id: id,
  message_url: url,
  message_text: z.string().min(1).max(30000),
})
export const chatRequestQuery = pageQuery.extend({ project_id: id.optional() })
export const confirmChat = newIssue
  .pick({ summary: true, type_id: true, description: true })
  .extend({ project_id: id })
export const chatEvent = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('MESSAGE'),
    external_user: text,
    event_id: text,
    project_id: id,
    message_id: text,
    message_url: url,
    message_text: z.string().trim().min(1).max(30000),
  }),
  z.strictObject({
    action: z.literal('TRANSITION'),
    external_user: text,
    event_id: text,
    project_id: id,
    issue_id: id,
    issue_version: version,
    transition: changeStatus,
  }),
])
export const providerHook = z.union([
  chatEvent,
  devInput,
  z.looseObject({ repository: z.looseObject({ full_name: text }) }),
  z.looseObject({ project: z.looseObject({ path_with_namespace: text }), object_kind: text }),
  z.looseObject({ type: z.literal('url_verification'), challenge: text }),
  z.looseObject({
    type: z.literal('event_callback'),
    team_id: text,
    event_id: text,
    event: z.looseObject({ type: z.enum(['app_mention', 'message']) }),
  }),
  z.looseObject({
    type: z.literal('message'),
    id: text,
    channelData: z.looseObject({}),
    from: z.looseObject({}),
    text,
  }),
])
const capabilities = z.strictObject({
  provider: z.enum([...providers, 'PUSH', 'SMTP', 'FILES']),
  authorize: z.boolean(),
  validate: z.boolean(),
  pull_page: z.boolean(),
  consume_event: z.boolean(),
  execute: z.boolean(),
  health: z.boolean(),
  revoke: z.boolean(),
})
export type AdapterManifest = z.infer<typeof capabilities>
export type ChatEvent = z.infer<typeof chatEvent>
export type ChatRequestQuery = z.infer<typeof chatRequestQuery>
export type ServiceOption = z.infer<typeof serviceChoice>
export type ExternalUser = z.infer<typeof mapping>
export type MappingInput = z.infer<typeof userMapping>
export type ExternalLink = z.infer<typeof link>
export type LinkInput = z.infer<typeof linkInput>
export type ChatNotify = z.infer<typeof notifyChat>
export type ChatProposal = z.infer<typeof proposal>
export type ChatConfirm = z.infer<typeof confirmChat>
const services = tenant + '/projects/{id}/service-options'
const users = tenant + '/connections/{id}/mappings'
const links = tenant + '/issues/{id}/integrations'
const requests = tenant + '/chat/requests'
const missing = errorCase(404, 'NOT_FOUND'),
  conflict = errorCase(409, 'CONFLICT')
const empty = { data: [], next_cursor: null, has_more: false }
const person = { external_id: 'U00045', user_id: exampleId, source_revision: 1 }
const reference = {
  connection_id: exampleId,
  external_id: '991',
  url: 'https://demo.atlassian.net/wiki/spaces/OPS/pages/991',
  title: 'Протокол приёмки',
}
export const providerOperations: Operation[] = [
  {
    id: 'provider.manifests',
    method: 'GET',
    path: tenant + '/providers',
    scope: 'administrator',
    summary: 'Доступные операции каждого поставщика',
    response: z.strictObject({ providers: z.array(capabilities) }),
    examples: [
      {
        result: {
          providers: [
            {
              provider: 'SMTP',
              authorize: false,
              validate: true,
              pull_page: false,
              consume_event: false,
              execute: true,
              health: false,
              revoke: false,
            },
          ],
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'serviceOption.list',
    method: 'GET',
    path: services,
    scope: 'project',
    summary: 'Доступные подключения проекта',
    query: pageQuery,
    response: pageOf(serviceChoice),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'mapping.list',
    method: 'GET',
    path: users,
    scope: 'administrator',
    summary: 'Сопоставленные учётные записи сервиса',
    query: pageQuery,
    response: pageOf(mapping),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'mapping.create',
    method: 'POST',
    path: users,
    scope: 'administrator',
    summary: 'Сопоставить или обновить внешний идентификатор',
    request: userMapping,
    response: mapping,
    status: 201,
    examples: [{ body: person, result: { ...person, id: exampleId, version: 1 } }, conflict],
  },
  {
    id: 'mapping.remove',
    method: 'DELETE',
    path: users + '/{mapping_id}',
    scope: 'administrator',
    summary: 'Отключить сопоставление человека',
    match: true,
    status: 204,
    examples: [{}, missing],
  },
  {
    id: 'integrationLink.list',
    method: 'GET',
    path: links,
    scope: 'issue',
    summary: 'Доступные сообщения и страницы для задачи',
    query: pageQuery,
    response: pageOf(link),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'integrationLink.create',
    method: 'POST',
    path: links,
    scope: 'issue',
    summary: 'Связать задачу со страницей Confluence',
    request: linkInput,
    response: link,
    status: 201,
    examples: [
      {
        body: reference,
        result: { ...reference, id: exampleId, version: 1, provider: 'CONFLUENCE', kind: 'PAGE' },
      },
      conflict,
    ],
  },
  {
    id: 'integrationLink.remove',
    method: 'DELETE',
    path: links + '/{link_id}',
    scope: 'issue',
    summary: 'Отвязать сообщение или страницу',
    match: true,
    status: 204,
    examples: [{}, missing],
  },
  {
    id: 'chat.notify',
    method: 'POST',
    path: tenant + '/issues/{id}/notify-chat',
    scope: 'issue',
    summary: 'Отправить уведомление о задаче в выбранный канал',
    request: notifyChat,
    response: z.strictObject({ delivery_id: id }),
    status: 202,
    examples: [
      { body: { connection_id: exampleId, destination: 'C123' }, result: { delivery_id: exampleId } },
      missing,
    ],
  },
  {
    id: 'chat.requests',
    method: 'GET',
    path: requests,
    scope: 'organization',
    summary: 'Мои сообщения для создания задач',
    query: chatRequestQuery,
    response: pageOf(proposal),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'chat.confirm',
    method: 'POST',
    path: requests + '/{id}/confirm',
    scope: 'project',
    summary: 'Подтвердить проект и содержание задачи из чата',
    match: true,
    request: confirmChat,
    response: z.strictObject({ issue_id: id, key: z.string() }),
    examples: [
      {
        body: { project_id: exampleId, type_id: exampleId, summary: 'Оформить возврат' },
        result: { issue_id: exampleId, key: 'SHOP-42' },
      },
      conflict,
    ],
  },
]
