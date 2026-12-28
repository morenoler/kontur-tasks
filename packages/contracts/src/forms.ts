import { z } from 'zod'
import {
  id,
  version,
  pageQuery,
  pageOf,
  tenant,
  errorCase,
  exampleId as uid,
  type Operation,
} from './base.js'
import { fieldValue, fieldKind } from './fields.js'

const title = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !s.includes('\0'))
const key = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/)
  .refine((s) => !Object.hasOwn(Object.prototype, s) && s !== 'prototype')
const mode = z.enum(['CREATORS', 'MEMBERS', 'PUBLIC'])
const question = z.strictObject({
  key,
  label: title,
  required: z.boolean(),
  when: z.strictObject({ key, equals: fieldValue }).optional(),
})
const mapped = question.extend({
  target: z.union([z.enum(['summary', 'description', 'due_date', 'start_date']), id]),
})
const edit = z.strictObject({ title, mode, type_id: id, questions: z.array(mapped).max(100) })
const create = edit.extend({ project_id: id })
const stored = create.extend({
  id,
  version,
  current_revision_id: id.nullable(),
  published_mode: mode.nullable(),
  has_changes: z.boolean(),
})
const policy = z.strictObject({ enabled: z.boolean() })
const rule = policy.extend({ version })
const choice = z.strictObject({ id, name: z.string() })
const exposed = question.extend({ kind: fieldKind.exclude(['USER']), options: z.array(choice) })
export const schema = z.strictObject({ title, revision_id: id, questions: z.array(exposed) })
export const submission = z.strictObject({
  revision_id: id,
  answers: z.record(key, fieldValue).refine((v) => Object.keys(v).length <= 100),
})
export type FormDraft = z.infer<typeof edit>
export type NewForm = z.infer<typeof create>
export type FormInfo = z.infer<typeof stored>
export type FormSchema = z.infer<typeof schema>
export type FormQuestion = FormDraft['questions'][number]
export type FormInput = z.infer<typeof submission>
export type FormPolicy = z.infer<typeof rule>

/** Only previously visible questions can supply an answer to a condition. */
export function questionVisible(q: Pick<FormQuestion, 'when'>, answers: FormInput['answers']) {
  if (!q.when) return true
  return (
    Object.hasOwn(answers, q.when.key) &&
    JSON.stringify(answers[q.when.key]) === JSON.stringify(q.when.equals)
  )
}
const project = 'project',
  admin = 'administrator'
const path = tenant + '/forms/{id}',
  settings = tenant + '/settings/public-forms'
const item = { label: 'Тема', key: 'subject', required: true }
const draft = { title: 'Запрос', type_id: uid, mode: 'MEMBERS', questions: [{ ...item, target: 'summary' }] }
const sample = { ...draft, project_id: uid }
const created = {
  ...sample,
  id: uid,
  version: 1,
  current_revision_id: null,
  published_mode: null,
  has_changes: true,
}
const published = {
  ...created,
  version: 2,
  current_revision_id: uid,
  published_mode: 'MEMBERS',
  has_changes: false,
}
const missing = errorCase(404, 'NOT_FOUND')
const stale = errorCase(412, 'STALE_VERSION')
export const formOperations: Operation[] = [
  {
    id: 'form.policy',
    method: 'GET',
    scope: admin,
    path: settings,
    summary: 'Разрешение организации на публичные формы',
    response: rule,
    examples: [{ result: { enabled: false, version: 1 } }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'form.configure',
    method: 'PATCH',
    scope: admin,
    path: settings,
    summary: 'Разрешить публикацию или отозвать все публичные ссылки',
    match: true,
    request: policy,
    response: rule,
    examples: [{ body: { enabled: true }, result: { enabled: true, version: 2 } }, stale],
  },
  {
    id: 'form.list',
    method: 'GET',
    scope: project,
    path: tenant + '/projects/{id}/forms',
    query: pageQuery,
    response: pageOf(stored),
    summary: 'Черновики и публикации проекта',
    examples: [{ result: { data: [created], has_more: false, next_cursor: null } }, missing],
  },
  {
    id: 'form.create',
    method: 'POST',
    scope: project,
    path: tenant + '/forms',
    request: create,
    response: stored,
    status: 201,
    summary: 'Создать черновик формы',
    examples: [{ body: sample, result: created }, errorCase(403, 'FORBIDDEN')],
  },
  {
    id: 'form.edit',
    method: 'PATCH',
    scope: project,
    path,
    request: edit,
    match: true,
    response: stored,
    summary: 'Обновить черновик без изменения опубликованных вопросов',
    examples: [{ body: draft, result: { ...created, version: 2 } }, stale],
  },
  {
    id: 'form.publish',
    method: 'POST',
    scope: project,
    path: path + '/publish',
    match: true,
    response: stored,
    summary: 'Опубликовать неизменяемую редакцию и заменить ссылку',
    examples: [{ result: published }, errorCase(422, 'VALIDATION_ERROR')],
  },
  {
    id: 'form.revoke',
    method: 'POST',
    scope: project,
    path: path + '/revoke',
    match: true,
    response: stored,
    summary: 'Закрыть форму и отозвать ссылку',
    examples: [{ result: { ...created, version: 3 } }, stale],
  },
  {
    id: 'form.link',
    method: 'GET',
    scope: project,
    path: path + '/link',
    response: z.strictObject({ token: z.string().nullable(), revision_id: id }),
    summary: 'Получить ссылку действующей редакции для распространения',
    examples: [{ result: { token: null, revision_id: uid } }, missing],
  },
  {
    id: 'form.read',
    method: 'GET',
    scope: 'form',
    path,
    response: schema,
    summary: 'Получить вопросы по сессии участника или X-Form-Token и установить анонимную сессию',
    examples: [
      {
        result: { title: draft.title, revision_id: uid, questions: [{ ...item, kind: 'TEXT', options: [] }] },
      },
      missing,
    ],
  },
  {
    id: 'form.submit',
    method: 'POST',
    scope: 'form',
    path: path + '/submissions',
    request: submission,
    response: z.strictObject({ receipt: id }),
    summary: 'Отправить ответы в сессии формы и получить квитанцию',
    examples: [
      { body: { revision_id: uid, answers: { subject: 'Помогите' } }, result: { receipt: uid } },
      errorCase(409, 'CONFLICT'),
    ],
  },
]
