import { z } from 'zod'
import { api, tenant, exampleId as uid, id, type Operation, errorCase, version, dateTime } from './base.js'
import { me } from './identity.js'

export const startSignIn = z.strictObject({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  mode: z.enum(['link', 'login']),
})
export const finishSignIn = z.strictObject({
  code: z.string().min(1).max(8192),
  state: z
    .string()
    .regex(/^[a-f0-9-]{36}\.[A-Za-z0-9_-]{43}$/)
    .refine((v) => id.safeParse(v.slice(0, 36)).success),
  iss: z.string().min(1).max(2048).optional(),
})
export const identityConnection = z.strictObject({
  enabled: z.boolean(),
  linked: z.boolean(),
  managed: z.boolean(),
  scoped: z.boolean(),
  issuer: z.string().nullable(),
})
export const directoryScopes = ['users.read', 'users.write', 'groups.read', 'groups.write'] as const
const scopes = z
  .array(z.enum(directoryScopes))
  .min(1)
  .max(4)
  .refine((s) => s.length === new Set(s).size)
export const directoryGrant = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes,
  expires_in_days: z.number().int().min(1).max(365),
})
const directoryKey = z.strictObject({
  id,
  version,
  owner_id: id,
  name: z.string(),
  scopes,
  created_at: dateTime,
  expires_at: dateTime,
  revoked_at: dateTime.nullable(),
})
const issuedKey = directoryKey.extend({ token: z.string().optional() })
const directory = z.strictObject({
  configured: z.boolean(),
  domains: z.array(z.string()),
  base_url: z.string().nullable(),
  users: z.int().nonnegative(),
  groups: z.int().nonnegative(),
  tokens: z.array(directoryKey),
})
export type DirectoryInfo = z.infer<typeof directory>
export type DirectoryGrant = z.infer<typeof directoryGrant>
export type DirectoryKey = z.infer<typeof issuedKey>
export type DirectoryScope = (typeof directoryScopes)[number]
export type IdentityConnection = z.infer<typeof identityConnection>
export type SignInAttempt = z.infer<typeof startSignIn>
export type SignInResponse = z.infer<typeof finishSignIn>
const noAccess = errorCase(403, 'FORBIDDEN')
const example = {
  id: uid,
  version: 1,
  owner_id: uid,
  name: 'North',
  scopes: ['users.read'],
  created_at: '2026-01-01T00:00:00Z',
  expires_at: '2026-02-01T00:00:00Z',
  revoked_at: null,
}
const root = tenant + '/directory'
const issuer = 'https://login.example.org'
const auth = api + '/auth/oidc'
export const federationOperations: Operation[] = [
  {
    id: 'oidc.start',
    path: auth + '/start',
    method: 'POST',
    scope: 'optional_identity',
    summary: 'Начать вход или привязку удостоверения по OIDC',
    request: startSignIn,
    response: z.strictObject({ url: z.url() }),
    examples: [
      { body: { slug: 'north', mode: 'login' }, result: { url: issuer + '/authorize' } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'oidc.complete',
    path: auth + '/complete',
    method: 'POST',
    scope: 'optional_identity',
    summary: 'Завершить вход или привязку по одноразовому коду',
    request: finishSignIn,
    response: me,
    examples: [
      {
        body: { state: uid + '.' + 'a'.repeat(43), code: 'example' },
        result: {
          user: {
            id: uid,
            email: 'anna@example.org',
            name: 'Anna',
            locale: 'ru',
            timezone: 'UTC',
            preferences: {},
            version: 1,
          },
          tenants: [
            { id: uid, slug: 'north', name: 'North', timezone: 'UTC', role: 'member', access_revision: 1 },
          ],
          csrf_token: 'example-only',
        },
      },
      errorCase(401, 'UNAUTHENTICATED'),
    ],
  },
  {
    id: 'oidc.status',
    path: tenant + '/oidc',
    method: 'GET',
    scope: 'organization',
    summary: 'Узнать статус личной привязки',
    response: identityConnection,
    examples: [{ result: { enabled: true, managed: false, linked: false, scoped: false, issuer } }, noAccess],
  },
  {
    id: 'oidc.unlink',
    path: tenant + '/oidc',
    method: 'DELETE',
    scope: 'organization',
    summary: 'Отвязать личное удостоверение и завершить входы OIDC',
    status: 204,
    examples: [{}, noAccess],
  },
  {
    id: 'directory.list',
    path: root,
    method: 'GET',
    scope: 'administrator',
    summary: 'Показать настройки каталога и ключи без секретов',
    response: directory,
    examples: [
      {
        result: {
          configured: true,
          base_url: 'https://example.org/scim/v2',
          domains: ['example.org'],
          users: 3,
          groups: 1,
          tokens: [example],
        },
      },
      noAccess,
    ],
  },
  {
    id: 'directory.create',
    path: root + '/tokens',
    method: 'POST',
    scope: 'administrator',
    summary: 'Выпустить ограниченный ключ SCIM',
    status: 201,
    request: directoryGrant,
    response: issuedKey,
    examples: [
      {
        body: { name: example.name, scopes: example.scopes, expires_in_days: 31 },
        result: { ...example, token: 'example-only' },
      },
      noAccess,
    ],
  },
  {
    id: 'directory.revoke',
    path: root + '/tokens/{id}',
    method: 'DELETE',
    scope: 'administrator',
    summary: 'Отозвать ключ SCIM',
    status: 204,
    match: true,
    examples: [{}, noAccess],
  },
]
