import { z } from 'zod'
import {
  id,
  version,
  dateTime,
  pageOf,
  pageQuery,
  tenant,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'
import { person } from './projects.js'
import { issueRef } from './issues.js'
import { assetKinds, assetEvents, assetDispositions, assetDirections } from './asset-options.js'
export type { AssetKind, AssetEvent, AssetDirection } from './asset-options.js'

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => !v.includes('\0'))
const key = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,62}$/)
  .refine((v) => v !== 'constructor' && v !== 'prototype')
const status = z.string().regex(/^[A-Z][A-Z0-9_]{0,62}$/)
const name = text(160)
const assetKey = text(128)
const attribute = z.strictObject({
  key,
  name,
  kind: z.enum(assetKinds),
  required: z.boolean(),
  is_unique: z.boolean(),
  restricted: z.boolean(),
  options: z.array(name).max(100),
})
const type = z.strictObject({
  key,
  name,
  statuses: z.array(status).min(1).max(100),
  attributes: z.array(attribute).max(100),
})
export const assetSchemaInput = z.strictObject({
  project_id: id,
  key,
  name,
  link_kinds: z.array(key).max(100),
  types: z.array(type).min(1).max(100),
})
const assetSchema = assetSchemaInput.extend({
  id,
  version,
  can_manage: z.boolean(),
  can_write: z.boolean(),
  types: z.array(type.extend({ id, attributes: z.array(attribute.extend({ id })) })),
})
const scalar = z.union([
  z
    .string()
    .max(4096)
    .refine((v) => !v.includes('\0')),
  z.number().finite(),
  z.boolean(),
])
const attributes = z.record(key, scalar).refine((v) => Object.keys(v).length <= 100)
export const assetInput = z.strictObject({
  type_id: id,
  asset_key: assetKey,
  status,
  owner_id: id.nullable(),
  attributes,
})
export const assetPatch = assetInput
  .partial()
  .extend({
    attributes: z
      .record(key, scalar.nullable())
      .refine((v) => Object.keys(v).length <= 100)
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0)
export const assetSummary = assetInput.extend({
  id,
  version,
  project_id: id,
  schema_id: id,
  type_key: key,
  type_name: name,
  can_write: z.boolean(),
  owner_name: z.string().nullable(),
})
const assetHistory = z.strictObject({
  id,
  version,
  action: z.enum(assetEvents),
  actor: person,
  created_at: dateTime,
  changes: z.array(z.strictObject({ key: z.string(), before: scalar.nullable(), after: scalar.nullable() })),
})
const loan = z.strictObject({ id, request_id: id, recipient_id: id.nullable(), created_at: dateTime })
const personalLoan = z.strictObject({
  asset_key: assetKey,
  type_name: name,
  created_at: dateTime,
  returned_at: dateTime.nullable(),
})
const asset = assetSummary.extend({
  active_loan: loan.nullable(),
  history: pageOf(assetHistory),
  issues: pageOf(issueRef),
})
const linkGroup = z.strictObject({
  asset: assetSummary,
  edges: z.array(
    z.strictObject({ id, kind: z.string(), direction: z.enum(['IN', 'OUT']), managed: z.boolean() }),
  ),
})
const request = z.strictObject({ id, key: z.string(), summary: z.string(), recipients: z.array(person) })
const loanInput = z.strictObject({ request_id: id, recipient_id: id })
const returnInput = z.strictObject({ loan_id: id, disposition: z.enum(assetDispositions) })
const linkInput = z.strictObject({ target_id: id, kind: key })
const schemas = pageOf(assetSchema).extend({ can_manage: z.boolean() })
const issueAssets = pageOf(assetSummary).extend({ issue_version: version, can_manage: z.boolean() })
const schemaQuery = pageQuery.extend({ project_id: id.optional() })
const searchQuery = pageQuery.extend({ q: text(160).optional() })
const assetQuery = searchQuery.extend({ schema_id: id.optional(), type_id: id.optional() })
const linkQuery = pageQuery.extend({ direction: z.enum(assetDirections).optional() })
export type AssetSchemaInput = z.infer<typeof assetSchemaInput>
export type AssetSchema = z.infer<typeof assetSchema>
export type AssetType = AssetSchema['types'][number]
export type AssetAttribute = AssetType['attributes'][number]
export type AssetSchemaList = z.infer<typeof schemas>
export type AssetInput = z.infer<typeof assetInput>
export type AssetPatch = z.infer<typeof assetPatch>
export type AssetScalar = z.infer<typeof scalar>
export type AssetSummary = z.infer<typeof assetSummary>
export type Asset = z.infer<typeof asset>
export type AssetHistory = z.infer<typeof assetHistory>
export type AssetLoan = z.infer<typeof loan>
export type PersonalAssetLoan = z.infer<typeof personalLoan>
export type AssetLinkGroup = z.infer<typeof linkGroup>
export type AssetRequest = z.infer<typeof request>
export type AssetLoanInput = z.infer<typeof loanInput>
export type AssetReturnInput = z.infer<typeof returnInput>
export type AssetLinkInput = z.infer<typeof linkInput>
export type IssueAssets = z.infer<typeof issueAssets>
export type AssetPageQuery = z.infer<typeof pageQuery>
export type AssetSchemaQuery = z.infer<typeof schemaQuery>
export type AssetSearchQuery = z.infer<typeof searchQuery>
export type AssetQuery = z.infer<typeof assetQuery>
export type AssetLinkQuery = z.infer<typeof linkQuery>

const scope = 'project',
  base = tenant + '/assets',
  config = tenant + '/asset-schemas',
  schemaItem = config + '/{id}',
  item = base + '/{id}',
  links = item + '/links',
  field = tenant + '/issues/{id}/assets'
const missing = errorCase(404, 'NOT_FOUND'),
  forbidden = errorCase(403, 'FORBIDDEN'),
  stale = errorCase(412, 'STALE_VERSION'),
  conflict = errorCase(409, 'CONFLICT')
const page = { data: [], has_more: false, next_cursor: null }
const serial: AssetSchemaInput['types'][number]['attributes'][number] = {
  key: 'serial_number',
  name: 'Серийный номер',
  kind: 'TEXT',
  required: true,
  is_unique: true,
  restricted: false,
  options: [],
}
const laptop = {
  name: 'Ноутбук',
  key: 'Laptop',
  statuses: ['AVAILABLE', 'ASSIGNED', 'REPAIR', 'RETIRED'],
  attributes: [serial],
}
const definition: AssetSchemaInput = {
  project_id: uid,
  key: 'IT',
  name: 'Оборудование',
  link_kinds: ['USES'],
  types: [laptop],
}
const stored: AssetSchema = {
  ...definition,
  id: uid,
  version: 1,
  can_manage: true,
  can_write: true,
  types: [{ ...laptop, id: uid, attributes: [{ ...serial, id: uid }] }],
}
const sample: AssetInput = {
  type_id: uid,
  asset_key: 'IT-42',
  status: 'AVAILABLE',
  owner_id: null,
  attributes: { serial_number: 'SN42' },
}
const summary: AssetSummary = {
  ...sample,
  id: uid,
  version: 1,
  schema_id: uid,
  project_id: uid,
  type_key: laptop.key,
  type_name: laptop.name,
  owner_name: null,
  can_write: true,
}
const detail: Asset = { ...summary, history: page, issues: page, active_loan: null }
const fieldPage: IssueAssets = { ...page, issue_version: 1, can_manage: true }
export const assetOperations: Operation[] = [
  {
    id: 'asset.schemas',
    scope,
    method: 'GET',
    path: config,
    summary: 'Доступные схемы активов',
    query: schemaQuery,
    response: schemas,
    examples: [
      { query: { project_id: uid }, result: { ...page, data: [stored], can_manage: true } },
      forbidden,
    ],
  },
  {
    id: 'asset.schema',
    scope,
    method: 'GET',
    path: schemaItem,
    summary: 'Типы, поля и состояния схемы',
    response: assetSchema,
    examples: [{ result: stored }, missing],
  },
  {
    id: 'asset.createSchema',
    scope,
    method: 'POST',
    path: config,
    summary: 'Создать схему активов',
    request: assetSchemaInput,
    response: assetSchema,
    status: 201,
    examples: [{ body: definition, result: stored }, forbidden],
  },
  {
    id: 'asset.updateSchema',
    scope,
    method: 'PUT',
    path: schemaItem,
    summary: 'Изменить определение схемы',
    request: assetSchemaInput,
    response: assetSchema,
    match: true,
    examples: [{ body: definition, result: { ...stored, version: 2 } }, stale],
  },
  {
    id: 'asset.users',
    scope,
    method: 'GET',
    path: schemaItem + '/users',
    summary: 'Участники для атрибутов и назначения владельца',
    query: searchQuery,
    response: pageOf(person),
    examples: [{ result: page }, missing],
  },
  {
    id: 'asset.list',
    scope,
    method: 'GET',
    path: base,
    summary: 'Найти доступные активы по ключу',
    query: assetQuery,
    response: pageOf(assetSummary),
    examples: [{ query: { schema_id: uid }, result: { ...page, data: [summary] } }, forbidden],
  },
  {
    id: 'asset.get',
    scope,
    method: 'GET',
    path: item,
    summary: 'Карточка актива, история и задачи',
    response: asset,
    examples: [{ result: detail }, missing],
  },
  {
    id: 'asset.create',
    scope,
    method: 'POST',
    path: base,
    summary: 'Зарегистрировать актив',
    request: assetInput,
    response: asset,
    status: 201,
    examples: [{ body: sample, result: detail }, forbidden],
  },
  {
    id: 'asset.update',
    scope,
    method: 'PATCH',
    path: item,
    summary: 'Изменить реквизиты или атрибуты актива',
    request: assetPatch,
    response: asset,
    match: true,
    examples: [{ body: { status: 'REPAIR' }, result: { ...detail, status: 'REPAIR', version: 2 } }, stale],
  },
  {
    id: 'asset.history',
    scope,
    method: 'GET',
    path: item + '/history',
    summary: 'История изменений актива',
    query: pageQuery,
    response: pageOf(assetHistory),
    examples: [{ result: page }, missing],
  },
  {
    id: 'asset.issues',
    scope,
    method: 'GET',
    path: item + '/issues',
    summary: 'Доступные связанные задачи',
    query: pageQuery,
    response: pageOf(issueRef),
    examples: [{ result: page }, missing],
  },
  {
    id: 'asset.links',
    scope,
    method: 'GET',
    path: links,
    summary: 'Ближайшие соседи актива по направлению',
    query: linkQuery,
    response: pageOf(linkGroup),
    examples: [{ query: { direction: 'BOTH' }, result: page }, missing],
  },
  {
    id: 'asset.link',
    scope,
    method: 'POST',
    path: links,
    summary: 'Добавить исходящую связь актива',
    request: linkInput,
    match: true,
    response: asset,
    examples: [
      {
        body: { target_id: '00000000-0000-4000-8000-000000000002', kind: 'USES' },
        result: { ...detail, version: 2 },
      },
      conflict,
    ],
  },
  {
    id: 'asset.unlink',
    scope,
    method: 'DELETE',
    path: links + '/{link_id}',
    summary: 'Удалить ручную связь актива',
    match: true,
    status: 204,
    examples: [{ status: 204 }, stale],
  },
  {
    id: 'asset.requests',
    scope,
    method: 'GET',
    path: item + '/requests',
    summary: 'Заявки и допустимые получатели техники',
    query: searchQuery,
    response: pageOf(request),
    examples: [{ result: page }, forbidden],
  },
  {
    id: 'asset.loan',
    scope,
    method: 'POST',
    path: item + '/loans',
    summary: 'Выдать актив по заявке',
    match: true,
    request: loanInput,
    response: asset,
    examples: [
      {
        body: { request_id: uid, recipient_id: uid },
        result: {
          ...detail,
          status: 'ASSIGNED',
          owner_id: uid,
          owner_name: 'Иван',
          active_loan: { id: uid, request_id: uid, recipient_id: uid, created_at: '2027-01-11T09:00:00Z' },
          version: 2,
        },
      },
      stale,
    ],
  },
  {
    id: 'asset.portalLoans',
    scope: 'portal',
    method: 'GET',
    path: tenant + '/portal/{slug}/requests/{id}/loans',
    summary: 'Техника, выданная мне по этому обращению',
    query: pageQuery,
    response: pageOf(personalLoan),
    examples: [{ result: page }, missing],
  },
  {
    id: 'asset.return',
    scope,
    method: 'POST',
    path: item + '/returns',
    summary: 'Вернуть актив на склад или в ремонт',
    match: true,
    request: returnInput,
    response: asset,
    examples: [
      { body: { loan_id: uid, disposition: 'REPAIR' }, result: { ...detail, status: 'REPAIR', version: 3 } },
      conflict,
    ],
  },
  {
    id: 'asset.forIssue',
    scope: 'issue',
    method: 'GET',
    path: field,
    summary: 'Активы в поле задачи',
    query: pageQuery,
    response: issueAssets,
    examples: [{ result: fieldPage }, missing],
  },
  {
    id: 'asset.attach',
    scope: 'issue',
    method: 'POST',
    path: field,
    summary: 'Связать актив с задачей без выдачи',
    match: true,
    request: z.strictObject({ asset_id: id }),
    response: issueAssets,
    examples: [
      { body: { asset_id: uid }, result: { ...fieldPage, issue_version: 2, data: [summary] } },
      stale,
    ],
  },
  {
    id: 'asset.detach',
    scope: 'issue',
    method: 'DELETE',
    path: field + '/{asset_id}',
    summary: 'Исключить актив из поля задачи',
    match: true,
    response: issueAssets,
    examples: [{ result: { ...fieldPage, issue_version: 3 } }, conflict],
  },
]
