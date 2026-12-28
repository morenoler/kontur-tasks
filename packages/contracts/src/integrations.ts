import { providerOperations, providerHook } from './provider-actions.js'
import { issueRef } from './issues.js'
import { developmentOperations, noteOperations } from './development.js'
import { z } from 'zod'
import {
  api,
  tenant,
  id,
  version,
  dateTime,
  pageOf,
  pageQuery,
  errorCase,
  exampleId,
  type Operation,
} from './base.js'

export const maxHookBytes = 1024 * 1024
import {
  providers,
  tokenScopes,
  connectionScopes,
  hookEvents,
  blockersManifest,
  blockerReportManifest,
} from './integration-options.js'
export { providers, tokenScopes, connectionScopes, hookEvents, blockersManifest, blockerReportManifest }
const unique = <T>(values: T[]) => new Set(values).size === values.length
const fixed = { id, version, created_at: dateTime }
const name = z.string().trim().min(1).max(120)
const projectIds = z.array(id).min(1).max(100).refine(unique)
const account = z.string().trim().min(1).max(255)
const endpoint = z.url({ protocol: /^https$/ }).max(2048)
export const tokenInput = z.strictObject({
  asset_source_id: id.optional(),
  extension_id: id.optional(),
  name,
  scopes: z.array(z.enum(tokenScopes)).min(1).max(tokenScopes.length).refine(unique),
  expires_at: dateTime,
})
export const tokenView = tokenInput.extend({ ...fixed, revoked_at: dateTime.nullable() })
export const tokenIssued = tokenView.extend({ token: z.string().optional() })
export type Token = z.infer<typeof tokenView>
export type TokenInput = z.infer<typeof tokenInput>

const connectionBase = {
  name,
  provider: z.enum(providers),
  project_ids: projectIds,
  scopes: z.array(z.enum(connectionScopes)).min(1).max(3).refine(unique),
  external_account: account,
}
const readers = z.array(id).max(500).refine(unique)
export const connectionInput = z.strictObject({
  ...connectionBase,
  endpoint: endpoint.optional(),
  max_age_minutes: z.int().min(1).max(525600).optional(),
  reader_ids: readers.optional(),
  signing_secret: z.string().min(16).max(4096).optional(),
  access_token: z.string().min(1).max(16384).optional(),
})
export const connectionView = z.strictObject({
  ...fixed,
  ...connectionBase,
  owner_id: id,
  state: z.enum(['ACTIVE', 'REVOKED']),
  reader_ids: readers,
  endpoint: endpoint.nullable(),
  max_age_minutes: z.int().min(1).max(525600),
  last_sync_at: dateTime.nullable(),
})
const connectionCapabilities = z.strictObject({
  secret_storage: z.boolean(),
  webhook_destinations: z.boolean(),
  webhook_connection_ids: z.array(id).max(100),
})
export type ConnectionCapabilities = z.infer<typeof connectionCapabilities>
export const connectionCreated = connectionView.extend({ signing_secret: z.string().optional() })
export type Connection = z.infer<typeof connectionView>
export type ConnectionInput = z.infer<typeof connectionInput>
const hookBase = {
  connection_id: id,
  events: z.array(z.enum(hookEvents)).min(1).max(hookEvents.length).refine(unique),
  message_version: z.literal(1),
}
export const webhookInput = z.strictObject({ ...hookBase, filter_id: id.optional() })
export const webhookView = z.strictObject({
  extension_id: id.optional(),
  ...fixed,
  ...hookBase,
  filter_id: id.nullable(),
  active: z.boolean(),
})
export const deliveryView = z.strictObject({
  ...fixed,
  state: z.enum(['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'UNKNOWN']),
  attempt: z.int().nonnegative(),
  error_code: z.string().nullable(),
  attempts: z.array(
    z.strictObject({
      attempt: z.int().positive(),
      status: z.int().nullable(),
      code: z.string(),
      at: dateTime,
    }),
  ),
})
export type Webhook = z.infer<typeof webhookView>
export type WebhookInput = z.infer<typeof webhookInput>
export type HookDelivery = z.infer<typeof deliveryView>
const extensionScopes = z
  .array(z.enum(['issues.read', 'issues.write', 'webhooks.receive']))
  .max(3)
  .refine(unique)
export const manifestSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9.-]{1,63}$/),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .max(32),
  provider: name,
  api_versions: z.array(z.int().positive()).min(1).max(10).refine(unique),
  scopes: extensionScopes,
  points: z
    .array(z.enum(['PANEL', 'COMMAND', 'WEBHOOK']))
    .min(1)
    .max(3)
    .refine(unique),
})
export type Manifest = z.infer<typeof manifestSchema>
export const extensionInput = z.strictObject({
  manifest: manifestSchema,
  confirmed: z.literal(true),
  connection_id: id.optional(),
})
export const extensionView = z.strictObject({
  connection_id: id.optional(),
  ...fixed,
  manifest: manifestSchema,
  grants: extensionScopes,
  active: z.boolean(),
})
export const panelView = z.strictObject({
  id,
  manifest_id: z.enum(['demo.blockers', 'demo.blocker-report']),
  blockers: z.int().nonnegative(),
})
export type Extension = z.infer<typeof extensionView>
export type ExtensionInput = z.infer<typeof extensionInput>
export type ExtensionPanel = z.infer<typeof panelView>
export const inboundHook = z.strictObject({
  event_id: z.string().min(1).max(255),
  project_id: id,
  issue_id: id.optional(),
  data: z.record(z.string().max(120), z.unknown()).optional(),
})
export type InboundHook = z.infer<typeof inboundHook>
export const inboundAck = z.strictObject({ id, state: z.enum(['ACCEPTED', 'APPLIED', 'IGNORED']) })

const created = { id: exampleId, version: 1, created_at: '2026-03-01T10:00:00Z' }
const tokenExample = { name: 'Мой скрипт', scopes: ['read'], expires_at: '2027-01-01T00:00:00Z' }
const serviceExample = {
  name: 'Обновление ERP',
  provider: 'WEBHOOK',
  project_ids: [exampleId],
  scopes: ['read', 'send'],
  external_account: 'finance',
  endpoint: 'https://erp.example.org/events',
}
const connected = {
  owner_id: exampleId,
  ...created,
  ...serviceExample,
  endpoint: 'https://erp.example.org/',
  reader_ids: [],
  max_age_minutes: 1440,
  state: 'ACTIVE',
  last_sync_at: null,
}
const hookExample = { connection_id: exampleId, events: ['issue.created'], message_version: 1 }
const install = { manifest: blockersManifest, confirmed: true }
const unavailable = errorCase(404, 'NOT_FOUND')
const unauthorized = errorCase(403, 'FORBIDDEN')
const invalid = errorCase(422, 'VALIDATION_ERROR')
function list(
  op: string,
  path: string,
  summary: string,
  item: z.ZodType,
  scope: Operation['scope'] = 'administrator',
): Operation {
  return {
    id: op,
    method: 'GET',
    path: tenant + path,
    scope,
    summary,
    query: pageQuery,
    response: pageOf(item),
    examples: [
      { result: { data: [], next_cursor: null, has_more: false } },
      errorCase(409, 'CURSOR_INVALID'),
    ],
  }
}
function remove(
  kind: string,
  path: string,
  summary: string,
  scope: Operation['scope'] = 'administrator',
): Operation {
  return {
    id: kind + '.revoke',
    method: 'DELETE',
    path: tenant + path + '/{id}',
    scope,
    summary,
    status: 204,
    match: true,
    examples: [{}, unavailable],
  }
}
export const integrationOperations: Operation[] = [
  ...providerOperations,
  ...developmentOperations,
  ...noteOperations,
  list('token.list', '/tokens', 'Посмотреть свои токены без секретов', tokenView, 'organization'),
  {
    id: 'token.create',
    method: 'POST',
    path: tenant + '/tokens',
    scope: 'organization',
    summary: 'Создать персональный токен. Секрет показывается один раз',
    request: tokenInput,
    status: 201,
    response: tokenIssued,
    examples: [
      {
        body: tokenExample,
        result: { ...created, ...tokenExample, revoked_at: null, token: 'example-once' },
      },
      invalid,
    ],
  },
  remove('token', '/tokens', 'Отозвать свой токен', 'organization'),
  {
    ...list(
      'connection.list',
      '/connections',
      'Получить список подключений и доступных получателей вебхуков на этой странице',
      connectionView,
    ),
    response: pageOf(connectionView).extend({ capabilities: connectionCapabilities }),
    examples: [
      {
        result: {
          data: [connected],
          next_cursor: null,
          has_more: false,
          capabilities: {
            secret_storage: true,
            webhook_destinations: true,
            webhook_connection_ids: [exampleId],
          },
        },
      },
      errorCase(409, 'CURSOR_INVALID'),
    ],
  },
  {
    id: 'connection.create',
    method: 'POST',
    path: tenant + '/connections',
    scope: 'administrator',
    summary: 'Подключить сервис к выбранным проектам',
    request: connectionInput,
    status: 201,
    response: connectionCreated,
    examples: [
      { body: serviceExample, result: { ...connected, signing_secret: 'example-once' } },
      unauthorized,
    ],
  },
  {
    id: 'connection.health',
    method: 'GET',
    path: tenant + '/connections/{id}/health',
    scope: 'administrator',
    summary: 'Узнать состояние подключения и время последнего обмена',
    response: connectionView,
    examples: [{ result: connected }, unavailable],
  },
  remove('connection', '/connections', 'Отключить сервис и остановить отправки'),
  list('webhook.list', '/webhooks', 'Получить подписки на события', webhookView),
  {
    id: 'webhook.create',
    method: 'POST',
    path: tenant + '/webhooks',
    scope: 'administrator',
    summary: 'Направить события подключения на проверенный HTTPS-адрес',
    request: webhookInput,
    status: 201,
    response: webhookView,
    examples: [
      { body: hookExample, result: { ...created, ...hookExample, active: true, filter_id: null } },
      invalid,
    ],
  },
  list(
    'webhook.deliveries',
    '/webhooks/{id}/deliveries',
    'Посмотреть состояние отправок и число попыток',
    deliveryView,
  ),
  remove('webhook', '/webhooks', 'Отключить подписку'),
  {
    id: 'hook.receive',
    method: 'POST',
    path: api + '/hooks/{connection_id}',
    scope: 'public',
    summary: 'Принять подписанное событие по исходному телу запроса',
    request: z.union([inboundHook, providerHook]),
    status: 202,
    response: inboundAck,
    errors: [401],
    examples: [
      {
        body: { event_id: 'bug-115', project_id: exampleId, data: { kind: 'created' } },
        result: { id: exampleId, state: 'ACCEPTED' },
      },
      errorCase(401, 'UNAUTHENTICATED'),
    ],
  },
  list('extension.list', '/extensions', 'Посмотреть установленные расширения', extensionView),
  {
    id: 'extension.install',
    method: 'POST',
    path: tenant + '/extensions',
    scope: 'administrator',
    summary: 'Подтвердить полномочия и установить проверенное расширение',
    request: extensionInput,
    status: 201,
    response: extensionView,
    examples: [
      {
        body: install,
        result: { ...created, manifest: blockersManifest, grants: blockersManifest.scopes, active: true },
      },
      invalid,
    ],
  },
  remove('extension', '/extensions', 'Отозвать полномочия и скрыть расширение'),
  list(
    'extension.command',
    '/issues/{id}/extensions/{extension_id}/blockers',
    'Выполнить команду расширения и показать доступные блокирующие задачи',
    issueRef,
    'issue',
  ),
  list(
    'extension.panels',
    '/issues/{id}/extensions',
    'Получить данные панелей в пределах прав читателя',
    panelView,
    'issue',
  ),
]
