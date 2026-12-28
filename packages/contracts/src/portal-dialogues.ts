import { z } from 'zod'
import { id, version, dateTime, tenant, exampleId as uid, errorCase, type Operation } from './base.js'
import { schema as form } from './forms.js'
import { portalCreate } from './service.js'

export const maxTurns = 12
const state = z.enum(['QUEUED', 'RUNNING', 'ANSWERED', 'REVIEW', 'TRANSFERRED'])
const reason = z.enum([
  'BY_CUSTOMER',
  'NO_SOURCE',
  'LIMIT',
  'UNAVAILABLE',
  'SENSITIVE',
  'SOURCE_CHANGED',
  'FORM_CHANGED',
])
const question = z
  .string()
  .trim()
  .min(1)
  .max(1500)
  .refine((value) => !value.includes('\0'))
const next = z.strictObject({ question })
const start = next.extend({ request_type_id: id, form_revision_id: id })
const transfer = portalCreate.extend({
  shared_turn_ids: z
    .array(id)
    .max(maxTurns)
    .refine((ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length),
})
// Command receipts never contain customer messages, provider output or article titles.
const acknowledgement = z.strictObject({ id, version, state })
const link = z.strictObject({ id, key: z.string() })
const answer = z.strictObject({
  article_id: id,
  revision_id: id,
  title: z.string(),
  quote: z.string().max(1000),
})
const turn = z.strictObject({ id, question, answer: answer.nullable(), created_at: dateTime })
const turns = z.array(turn).max(maxTurns)
const draft = z.strictObject({ name: z.string(), form, answers: portalCreate.shape.answers })
const dialogue = acknowledgement.extend({
  request_type_id: id,
  reason: reason.nullable(),
  purge_after: dateTime,
  turns,
  draft: draft.nullable(),
  request: link.nullable(),
})
const transcript = z.strictObject({ turns, purge_after: dateTime.nullable() })

export type PortalDialogue = z.infer<typeof dialogue>
export type DialogueReason = z.infer<typeof reason>
export type DialogueState = z.infer<typeof state>
export type DialogueReceipt = z.infer<typeof acknowledgement>
export type DialogueStart = z.infer<typeof start>
export type DialogueMessage = z.infer<typeof next>
export type DialogueTransfer = z.infer<typeof transfer>
export type DialogueTranscript = z.infer<typeof transcript>
export type DialogueLink = z.infer<typeof link>

const route = tenant + '/portal/{slug}/dialogues',
  one = route + '/{id}'
const missing = errorCase(404, 'NOT_FOUND')
const stale = errorCase(412, 'STALE_VERSION')
const first = { question: 'Как войти в личный кабинет?', request_type_id: uid, form_revision_id: uid }
const pending = { id: uid, version: 1, state: 'QUEUED' }
const at = '2027-01-02T10:00:00Z'
const preview = {
  ...pending,
  version: 3,
  state: 'ANSWERED',
  reason: null,
  purge_after: '2027-01-03T10:00:00Z',
  request_type_id: uid,
  draft: null,
  request: null,
  turns: [
    {
      id: uid,
      created_at: at,
      question: first.question,
      answer: { article_id: uid, revision_id: uid, title: 'Вход', quote: 'Откройте страницу профиля.' },
    },
  ],
}
export const portalDialogueOperations: Operation[] = [
  {
    id: 'portal.dialogueStart',
    method: 'POST',
    path: route,
    scope: 'portal',
    summary: 'Начать диалог по выбранной услуге',
    status: 201,
    request: start,
    response: acknowledgement,
    examples: [{ body: first, result: pending }, errorCase(409, 'FORM_CHANGED')],
  },
  {
    id: 'portal.dialogue',
    method: 'GET',
    path: one,
    scope: 'portal',
    summary: 'Диалог клиента с актуальными публикациями или формой передачи',
    response: dialogue,
    examples: [{ result: preview }, missing],
  },
  {
    id: 'portal.dialogueMessage',
    method: 'POST',
    path: one + '/messages',
    scope: 'portal',
    summary: 'Задать следующий вопрос по той же услуге',
    match: true,
    request: next,
    response: acknowledgement,
    examples: [{ body: { question: 'Как восстановить доступ?' }, result: { ...pending, version: 4 } }, stale],
  },
  {
    id: 'portal.dialogueTransfer',
    method: 'POST',
    path: one + '/transfer',
    scope: 'portal',
    summary: 'Остановить ответы и подготовить обращение специалисту',
    match: true,
    request: z.strictObject({}),
    response: acknowledgement,
    examples: [{ body: {}, result: { ...pending, version: 4, state: 'REVIEW' } }, stale],
  },
  {
    id: 'portal.dialogueConfirm',
    method: 'POST',
    path: one + '/confirm',
    scope: 'portal',
    summary: 'Подтвердить форму и передачу выбранной переписки специалисту',
    match: true,
    request: transfer,
    response: link,
    examples: [
      {
        body: {
          request_type_id: uid,
          form_revision_id: uid,
          answers: { summary: 'Проблема со входом' },
          attachment_ids: [],
          shared_turn_ids: [uid],
        },
        result: { id: uid, key: 'HELP-1' },
      },
      errorCase(409, 'FORM_CHANGED'),
    ],
  },
  {
    id: 'service.dialogue',
    method: 'GET',
    path: tenant + '/service/requests/{id}/dialogue',
    scope: 'project',
    summary: 'Разрешённая клиентом переписка по обращению',
    response: transcript,
    examples: [{ result: { turns: preview.turns, purge_after: preview.purge_after } }, missing],
  },
]
