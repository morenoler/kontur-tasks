import { z } from 'zod'
import { sections } from './navigation.js'
import {
  id,
  version,
  api,
  tenant,
  exampleId as uid,
  errorCase,
  pageQuery,
  pageOf,
  dateTime,
  type Operation,
} from './base.js'

export const address = z.email().max(320)
const name = z.string().trim().min(1).max(160)
export const timezone = z
  .string()
  .min(1)
  .max(100)
  .refine((v) => {
    if (!/^[a-zA-Z][a-zA-Z0-9._+/-]*$/.test(v)) return false
    try {
      new Intl.DateTimeFormat('en', { timeZone: v })
      return true
    } catch {
      return false
    }
  })
const locale = z.enum(['ru', 'en'])
const role = z.enum(['owner', 'admin', 'member', 'guest', 'customer'])
const state = z.enum(['ACTIVE', 'DISABLED'])
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const preferences = z.strictObject({
  email: z.boolean().optional(),
  assigned: z.boolean().optional(),
  mentions: z.boolean().optional(),
  workflow: z.boolean().optional(),
  approvals: z.boolean().optional(),
  watching: z.boolean().optional(),
  participating: z.boolean().optional(),
  sections: z
    .array(z.enum(sections))
    .length(sections.length)
    .refine((items) => new Set(items).size === items.length)
    .optional(),
  quiet_hours: z
    .strictObject({ start: time, end: time })
    .refine((hours) => hours.start !== hours.end)
    .nullable()
    .optional(),
  language: locale.optional(),
})
const profile = z.strictObject({
  id,
  email: address,
  name,
  locale,
  timezone,
  preferences: z.record(z.string(), z.unknown()),
  version,
})
const organization = z.strictObject({
  membership_id: id.optional(),
  membership_version: version.optional(),
  id,
  name,
  slug: z.string(),
  role,
  timezone,
  access_revision: version,
})
export const me = z.strictObject({ user: profile, tenants: z.array(organization), csrf_token: z.string() })
const member = z.strictObject({ id, user_id: id, name, email: address, role, state, version })
const inviteRoles = z.enum([
  'owner',
  'admin',
  'member',
  'guest',
  'customer',
  'project_admin',
  'viewer',
  'agent',
])
export const invite = z.strictObject({
  email: address,
  roles: z.array(inviteRoles).min(1).max(2),
  project_id: id.nullable().optional(),
})
const invitation = z.strictObject({
  id,
  email: address,
  roles: z.array(z.string()),
  project_id: id.nullable(),
  expires_at: dateTime,
  version,
})
export const login = z.strictObject({ email: address, password: z.string().min(1).max(256) })
export const profilePatch = z
  .strictObject({
    name: name.optional(),
    locale: locale.optional(),
    timezone: timezone.optional(),
    preferences: preferences.optional(),
  })
  .refine((value) => Object.keys(value).length > 0)
export const memberPatch = z
  .strictObject({ role: role.optional(), state: state.optional() })
  .refine((value) => Object.keys(value).length > 0)
export const memberQuery = pageQuery.extend({ q: z.string().trim().max(160).optional() })
export const auditQuery = pageQuery.extend({
  from: dateTime.optional(),
  to: dateTime.optional(),
  actor_id: id.optional(),
  subject_id: id.optional(),
  action: z.string().max(100).optional(),
  target_type: z.string().max(100).optional(),
  target_id: id.optional(),
})
const auditEntry = z.strictObject({
  id,
  actor_id: id.nullable(),
  subject_id: id.nullable(),
  target_id: id.nullable(),
  action: z.string(),
  target_type: z.string(),
  outcome: z.enum(['SUCCESS', 'DENIED', 'ERROR']),
  trace_id: z.string(),
  occurred_at: dateTime,
  changes: z.record(z.string(), z.unknown()),
})
const token = z.string().min(20).max(256)
const password = z
  .string()
  .max(256)
  .refine((v) => Array.from(v).length >= 12 && Array.from(v).length <= 128 && !/[\uD800-\uDFFF]/u.test(v))
export const acceptInvitation = z.union([
  z.strictObject({ token }),
  z.strictObject({ token, name, password }),
])
export const reset = z.strictObject({ token, password })
export const requestReset = z.strictObject({ email: address })
const example = {
  id: uid,
  email: 'member@example.test',
  name: 'Алексей',
  locale: 'ru',
  timezone: 'UTC',
  preferences: {},
  version: 1,
}
const session = {
  user: example,
  tenants: [{ id: uid, name: 'North', slug: 'north', role: 'member', timezone: 'UTC', access_revision: 1 }],
  csrf_token: 'example-only',
}
const empty = { data: [], has_more: false, next_cursor: null }
const noAccess = errorCase(403, 'FORBIDDEN')
const noSession = errorCase(401, 'UNAUTHENTICATED')
const invalid = errorCase(422, 'VALIDATION_ERROR')
const stale = errorCase(412, 'STALE_VERSION')
const fakePassword = 'example-only-password'
const fakeToken = 'example-only-not-a-valid-token'
const auth = api + '/auth/'
export const identityOperations: Operation[] = [
  {
    id: 'auth.login',
    method: 'POST',
    path: auth + 'login',
    summary: 'Войти по адресу и паролю',
    scope: 'public',
    request: login,
    response: me,
    examples: [{ body: { email: example.email, password: fakePassword }, result: session }, noSession],
  },
  {
    id: 'auth.demo',
    method: 'POST',
    path: auth + 'demo',
    summary: 'Открыть разрешённый локальный пример',
    scope: 'public',
    response: me,
    examples: [{ result: session }, errorCase(404, 'NOT_FOUND')],
  },
  {
    id: 'auth.logout',
    method: 'POST',
    path: auth + 'logout',
    summary: 'Завершить текущую сессию',
    scope: 'identity',
    status: 204,
    examples: [{}, noSession],
  },
  {
    id: 'auth.me',
    method: 'GET',
    path: api + '/me',
    summary: 'Показать профиль и организации',
    scope: 'identity',
    response: me,
    examples: [{ result: session }, noSession],
  },
  {
    id: 'auth.update',
    method: 'PATCH',
    path: api + '/me',
    summary: 'Изменить профиль',
    scope: 'identity',
    request: profilePatch,
    response: me,
    match: true,
    examples: [
      { body: { locale: 'en' }, result: { ...session, user: { ...example, locale: 'en', version: 2 } } },
      stale,
    ],
  },
  {
    id: 'auth.requestReset',
    method: 'POST',
    path: auth + 'reset-requests',
    summary: 'Запросить ссылку для смены пароля',
    scope: 'public',
    request: requestReset,
    status: 202,
    response: z.strictObject({ accepted: z.literal(true) }),
    examples: [{ body: { email: example.email }, result: { accepted: true } }, invalid],
  },
  {
    id: 'auth.reset',
    method: 'POST',
    path: auth + 'reset',
    summary: 'Сменить пароль и отозвать сессии',
    scope: 'public',
    request: reset,
    status: 204,
    examples: [{ body: { token: fakeToken, password: fakePassword } }, errorCase(410, 'LINK_EXPIRED')],
  },
  {
    id: 'auth.accept',
    method: 'POST',
    path: auth + 'accept-invitation',
    summary: 'Принять приглашение',
    scope: 'optional_identity',
    request: acceptInvitation,
    response: me,
    errors: [410],
    examples: [
      { body: { token: fakeToken, name: example.name, password: fakePassword }, result: session },
      { body: { token: fakeToken }, result: session },
    ],
  },
  {
    id: 'organization.invite',
    method: 'POST',
    path: tenant + '/invitations',
    summary: 'Пригласить в организацию',
    scope: 'administrator',
    request: invite,
    response: invitation,
    status: 201,
    examples: [
      {
        body: { email: example.email, roles: ['member'] },
        result: {
          id: uid,
          email: example.email,
          roles: ['member'],
          project_id: null,
          version: 1,
          expires_at: '2027-01-03T00:00:00Z',
        },
      },
      noAccess,
    ],
  },
  {
    id: 'organization.members',
    method: 'GET',
    path: tenant + '/members',
    summary: 'Найти участников',
    scope: 'organization',
    query: memberQuery,
    response: pageOf(member),
    examples: [{ result: empty }, noAccess],
  },
  {
    id: 'organization.editMember',
    method: 'PATCH',
    path: tenant + '/members/{id}',
    summary: 'Изменить права или доступ',
    scope: 'administrator',
    match: true,
    request: memberPatch,
    response: member,
    examples: [
      {
        body: { state: 'DISABLED' },
        result: {
          id: uid,
          user_id: uid,
          name: example.name,
          email: example.email,
          role: 'member',
          state: 'DISABLED',
          version: 2,
        },
      },
      errorCase(409, 'LAST_OWNER'),
    ],
  },
  {
    id: 'organization.leave',
    method: 'DELETE',
    path: tenant + '/members/{id}',
    scope: 'organization',
    summary: 'Покинуть организацию с сохранением авторства',
    match: true,
    status: 204,
    examples: [{}, errorCase(409, 'LAST_OWNER')],
  },
  {
    id: 'organization.audit',
    method: 'GET',
    path: tenant + '/audit',
    summary: 'Просмотреть журнал действий',
    scope: 'administrator',
    query: auditQuery,
    response: pageOf(auditEntry),
    examples: [{ result: empty }, noAccess],
  },
]
