import { z } from 'zod'
import { id, dateTime, tenant, exampleId as uid, type Operation } from './base.js'

export const scimContent = 'application/scim+json'
export const uri = {
  user: 'urn:ietf:params:scim:schemas:core:2.0:User',
  group: 'urn:ietf:params:scim:schemas:core:2.0:Group',
  provider: 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig',
  error: 'urn:ietf:params:scim:api:messages:2.0:Error',
  patch: 'urn:ietf:params:scim:api:messages:2.0:PatchOp',
  list: 'urn:ietf:params:scim:api:messages:2.0:ListResponse',
} as const
const schemas = <T extends string>(value: T) => z.tuple([z.literal(value)])
export const scimError = z.strictObject({
  schemas: schemas(uri.error),
  status: z.string().regex(/^[45]\d\d$/),
  detail: z.string(),
  scimType: z.string().optional(),
})
export const serviceProvider = {
  schemas: [uri.provider],
  patch: { supported: true },
  bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
  filter: { supported: true, maxResults: 100 },
  changePassword: { supported: false },
  sort: { supported: false },
  etag: { supported: true },
  authenticationSchemes: [
    {
      type: 'oauthbearertoken',
      name: 'Bearer',
      description: 'Tenant-scoped directory credential',
      primary: true,
    },
  ],
}
const supported = z.strictObject({ supported: z.boolean() })
const serviceSchema = z.strictObject({
  schemas: schemas(uri.provider),
  patch: supported,
  bulk: supported.extend({ maxOperations: z.int(), maxPayloadSize: z.int() }),
  filter: supported.extend({ maxResults: z.int() }),
  changePassword: supported,
  sort: supported,
  etag: supported,
  authenticationSchemes: z.array(
    z.strictObject({ type: z.string(), name: z.string(), description: z.string(), primary: z.boolean() }),
  ),
})
const printable = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !/[\p{Cc}]/u.test(v))
const externalId = printable(255).optional()
const meta = z.strictObject({
  resourceType: z.enum(['User', 'Group']),
  created: dateTime,
  lastModified: dateTime,
  version: z.string(),
  location: z.url(),
})
const member = z.object({ value: id })
export const scimUserInput = z.object({
  schemas: schemas(uri.user).optional(),
  externalId,
  userName: z.email().max(320),
  displayName: printable(160).optional(),
  name: z
    .object({
      formatted: printable(160).optional(),
      givenName: printable(160).optional(),
      familyName: printable(160).optional(),
    })
    .optional(),
  active: z.boolean().optional(),
  emails: z
    .array(
      z.object({ value: z.email().max(320), primary: z.boolean().optional(), type: z.string().optional() }),
    )
    .max(25)
    .optional(),
  // Credentials and role assignments are managed outside this protocol.
  password: z.never().optional(),
  roles: z.never().optional(),
  entitlements: z.never().optional(),
})
export const scimGroupInput = z.object({
  schemas: schemas(uri.group).optional(),
  displayName: printable(120),
  externalId,
  members: z.array(member).max(2000).optional(),
})
const user = z.strictObject({
  schemas: schemas(uri.user),
  id,
  externalId,
  userName: z.email(),
  displayName: printable(160),
  active: z.boolean(),
  name: z.strictObject({ formatted: z.string() }),
  emails: z.array(z.strictObject({ value: z.email(), primary: z.boolean(), type: z.literal('work') })),
  meta,
})
const group = z.strictObject({
  schemas: schemas(uri.group),
  id,
  externalId,
  displayName: printable(120),
  members: z.array(member),
  meta,
})
export const scimPatch = z.strictObject({
  schemas: schemas(uri.patch),
  Operations: z
    .array(
      z.strictObject({
        op: z.string().regex(/^(add|remove|replace)$/i),
        path: z.string().max(500).optional(),
        value: z.unknown().optional(),
      }),
    )
    .min(1)
    .max(100),
})
export const scimQuery = z.strictObject({
  startIndex: z.coerce.number().int().min(0).max(2147483647).optional(),
  count: z.coerce.number().int().min(0).max(2147483647).optional(),
  filter: z.string().max(1024).optional(),
})
export type ScimUser = z.infer<typeof user>
export type ScimGroup = z.infer<typeof group>
export type UserInput = z.infer<typeof scimUserInput>
export type GroupInput = z.infer<typeof scimGroupInput>
export type ScimPatch = z.infer<typeof scimPatch>
export type ScimQuery = z.infer<typeof scimQuery>
export type DirectoryKind = 'users' | 'groups'
export type DirectoryOperation = 'list' | 'get' | 'create' | 'replace' | 'patch' | 'delete'
export const scimRoot = tenant + '/scim/v2'
const listOf = (item: z.ZodType) =>
  z.strictObject({
    schemas: schemas(uri.list),
    startIndex: z.int().positive(),
    itemsPerPage: z.int().nonnegative(),
    totalResults: z.int().nonnegative(),
    Resources: z.array(item),
  })
const empty = { schemas: [uri.list], startIndex: 1, itemsPerPage: 0, totalResults: 0, Resources: [] }
const denied = { status: 401, result: { schemas: [uri.error], status: '401', detail: 'Unauthorized' } }
const base = { id: uid, externalId: 'north-123', displayName: 'North' }
const stamp = '2026-01-01T10:00:00Z'
function endpoints(kind: DirectoryKind): Operation[] {
  const person = kind === 'users'
  const type = person ? 'User' : 'Group'
  const schema = person ? user : group
  const request = person ? scimUserInput : scimGroupInput
  const path = scimRoot + '/' + type + 's'
  const single = path + '/{id}'
  const object = {
    ...base,
    schemas: [person ? uri.user : uri.group],
    meta: {
      resourceType: type,
      created: stamp,
      lastModified: stamp,
      version: 'W/"1"',
      location: 'https://example.test' + single.replaceAll(/{[a-z_]+}/g, uid),
    },
  }
  const address = 'alex@example.org'
  const result = person
    ? {
        ...object,
        userName: address,
        active: true,
        name: { formatted: base.displayName },
        emails: [{ value: address, primary: true, type: 'work' }],
      }
    : { ...object, members: [] }
  const body = person
    ? { userName: address, displayName: base.displayName }
    : { displayName: base.displayName }
  const patch = {
    schemas: [uri.patch],
    Operations: [{ op: 'replace', path: 'displayName', value: base.displayName }],
  }
  const title = person ? 'пользователя' : 'группу'
  const prefix = 'scim.' + kind + '.'
  const scope = 'scim'
  return [
    {
      id: prefix + 'list',
      method: 'GET',
      path,
      scope,
      summary: person ? 'Найти пользователей каталога' : 'Найти группы каталога',
      query: scimQuery,
      response: listOf(schema),
      examples: [{ result: empty }, denied],
    },
    {
      id: prefix + 'get',
      method: 'GET',
      path: single,
      scope,
      summary: 'Прочитать ' + title + ' каталога',
      response: schema,
      examples: [{ result }, denied],
    },
    {
      id: prefix + 'create',
      method: 'POST',
      path,
      scope,
      status: 201,
      summary: 'Создать ' + title + ' каталога',
      request,
      response: schema,
      examples: [{ body, result }, denied],
    },
    {
      id: prefix + 'replace',
      method: 'PUT',
      path: single,
      scope,
      summary: 'Заменить ' + title + ' каталога',
      request,
      response: schema,
      errors: [412],
      examples: [{ body, result }, denied],
    },
    {
      id: prefix + 'patch',
      method: 'PATCH',
      path: single,
      scope,
      summary: 'Обновить ' + title + ' каталога',
      request: scimPatch,
      response: schema,
      errors: [412],
      examples: [{ body: patch, result }, denied],
    },
    {
      id: prefix + 'delete',
      method: 'DELETE',
      path: single,
      scope,
      status: 204,
      summary: 'Удалить ' + title + ' каталога',
      errors: [412],
      examples: [{}, denied],
    },
  ]
}
export const scimOperations: Operation[] = [
  {
    id: 'scim.config',
    method: 'GET',
    path: scimRoot + '/ServiceProviderConfig',
    scope: 'scim',
    summary: 'Показать возможности SCIM 2.0',
    response: serviceSchema,
    examples: [{ result: serviceProvider }, denied],
  },
  ...endpoints('users'),
  ...endpoints('groups'),
]
