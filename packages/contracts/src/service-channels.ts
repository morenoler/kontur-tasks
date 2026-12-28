import { z } from 'zod'
import {
  tenant,
  id,
  version,
  dateTime,
  pageQuery,
  pageOf,
  errorCase,
  exampleId as uid,
  type Operation,
} from './base.js'
import { fieldValue } from './fields.js'
import { channelKinds, messageStates, messageReasons } from './service-channel-options.js'

const text = (max: number, min = 1) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !v.includes('\0'))
const fields = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/)
  .refine((key) => !Object.hasOwn(Object.prototype, key) && key !== 'prototype')
export const channelInput = z.strictObject({
  name: text(120),
  portal_id: id,
  kind: z.enum(channelKinds),
  request_type_id: id,
  enabled: z.boolean().optional(),
})
export const channelEdit = channelInput
  .pick({ name: true, request_type_id: true, enabled: true })
  .partial()
  .refine((value) => Object.keys(value).length > 0)
export const channel = channelInput.required().extend({ id, version, project_id: id })
const issued = channel.extend({ signing_secret: z.string().optional() })
export const channelEnvelope = z.strictObject({
  external_event_id: text(200),
  sender_email: z.email().max(254),
  sender_verified: z.boolean(),
  subject: text(255, 0).optional(),
  body: text(16000),
  conversation_id: id.optional(),
  form_revision_id: id.optional(),
  answers: z
    .record(fields, fieldValue)
    .refine((a) => Object.keys(a).length <= 100)
    .optional(),
})
const receipt = z.strictObject({
  id,
  version,
  state: z.enum(messageStates),
  reason: z.enum(messageReasons).nullable(),
  request_id: id.nullable(),
  conversation_id: id.nullable(),
})
const ack = receipt.extend({ duplicate: z.boolean() })
const message = receipt.extend({
  channel_id: id,
  kind: z.enum(channelKinds),
  external_event_id: z.string(),
  sender_email: z.email(),
  attempts: z.int().nonnegative(),
  subject: z.string().nullable(),
  created_at: dateTime,
})
const review = z.strictObject({
  id,
  version,
  kind: z.enum(channelKinds),
  subject: z.string(),
  body: z.string(),
  is_reply: z.boolean(),
  answers: z.array(z.strictObject({ key: z.string(), label: z.string(), value: z.string() })),
  created_at: dateTime,
})
const channelQuery = pageQuery.extend({ portal_id: id.optional() })
const messageQuery = channelQuery.extend({
  state: z.enum(messageStates).optional(),
  channel_id: id.optional(),
})
export type ChannelInput = z.infer<typeof channelInput>
export type ChannelEdit = z.infer<typeof channelEdit>
export type ServiceChannel = z.infer<typeof channel>
export type ChannelIssued = z.infer<typeof issued>
export type ChannelEnvelope = z.infer<typeof channelEnvelope>
export type MessageQuery = z.infer<typeof messageQuery>
export type ChannelReceipt = z.infer<typeof receipt>
export type ChannelAck = z.infer<typeof ack>
export type ChannelMessage = z.infer<typeof message>
export type CustomerReview = z.infer<typeof review>

const scope = 'project',
  project = tenant + '/service/projects/{id}',
  item = tenant + '/service/channels/{id}',
  portal = tenant + '/portal/{slug}/messages'
const denied = errorCase(403, 'FORBIDDEN'),
  stale = errorCase(412, 'STALE_VERSION'),
  missing = errorCase(404, 'NOT_FOUND')
const sample: ChannelInput = {
  name: 'Обращения по почте',
  portal_id: uid,
  request_type_id: uid,
  kind: 'EMAIL',
}
const service: ServiceChannel = { ...sample, id: uid, version: 1, project_id: uid, enabled: true }
const delivered: ChannelReceipt = {
  id: uid,
  version: 2,
  state: 'PROCESSED',
  reason: null,
  request_id: uid,
  conversation_id: uid,
}
const envelope: ChannelEnvelope = {
  external_event_id: 'example-365',
  sender_email: 'customer@example.org',
  sender_verified: true,
  subject: 'Доступ',
  body: 'Нужен доступ к заявке',
}
const empty = { data: [], has_more: false, next_cursor: null }
export const channelOperations: Operation[] = [
  {
    id: 'service.channels',
    scope,
    method: 'GET',
    path: project + '/channels',
    query: channelQuery,
    summary: 'Каналы приёма клиентских сообщений',
    response: pageOf(channel),
    examples: [{ result: { ...empty, data: [service] } }, denied],
  },
  {
    id: 'service.channelCreate',
    scope,
    method: 'POST',
    path: project + '/channels',
    summary: 'Создать канал и один раз показать ключ подписи',
    request: channelInput,
    response: issued,
    status: 201,
    examples: [{ body: sample, result: service }, denied],
  },
  {
    id: 'service.channelUpdate',
    scope,
    method: 'PATCH',
    path: item,
    match: true,
    summary: 'Обновить маршрут или отключить приём',
    request: channelEdit,
    response: channel,
    examples: [{ body: { enabled: false }, result: { ...service, version: 2, enabled: false } }, stale],
  },
  {
    id: 'service.channelRotate',
    scope,
    method: 'POST',
    path: item + '/rotate',
    match: true,
    summary: 'Заменить ключ подписи канала',
    response: issued,
    examples: [{ body: {}, result: { ...service, version: 2 } }, stale],
  },
  {
    id: 'service.channelReceive',
    scope: 'public',
    method: 'POST',
    path: item + '/messages',
    summary: 'Принять подписанное событие почты, виджета или чата',
    request: channelEnvelope,
    response: ack,
    status: 202,
    errors: [401],
    examples: [
      { body: envelope, result: { ...delivered, duplicate: false } },
      errorCase(401, 'UNAUTHENTICATED'),
    ],
  },
  {
    id: 'service.messages',
    scope,
    method: 'GET',
    path: project + '/messages',
    query: messageQuery,
    summary: 'Проверить карантин и ошибки маршрутизации',
    response: pageOf(message),
    examples: [{ query: { state: 'FAILED' }, result: empty }, denied],
  },
  {
    id: 'service.messageRetry',
    scope,
    method: 'POST',
    path: tenant + '/service/messages/{id}/retry',
    match: true,
    summary: 'Повторить маршрутизацию с проверкой отправителя',
    response: receipt,
    examples: [{ body: {}, result: delivered }, stale],
  },
  {
    id: 'service.customerMessages',
    scope: 'portal',
    method: 'GET',
    path: portal,
    query: pageQuery,
    summary: 'Получить свои сообщения для подтверждения',
    response: pageOf(review),
    examples: [{ result: empty }, missing],
  },
  {
    id: 'service.messageConfirm',
    scope: 'portal',
    method: 'POST',
    path: portal + '/{id}/confirm',
    match: true,
    summary: 'Подтвердить собственное сообщение клиента',
    response: receipt,
    examples: [{ body: {}, result: delivered }, missing],
  },
]
