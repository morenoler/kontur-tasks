import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AssetSchemaInput, AssetSummary, AssetLinkGroup } from '../../packages/contracts/src/assets.js'
import {
  assetKeyValid,
  assetSchemaProblem,
  assetScalar,
  assetDifference,
  assetGraph,
  assetValues,
  listTokens,
  assetQueryExample,
} from '../../apps/web/src/asset-model.js'

const definition: AssetSchemaInput = {
  project_id: 'project',
  key: 'IT',
  name: 'Оборудование',
  link_kinds: ['USES'],
  types: [
    {
      key: 'Laptop',
      name: 'Ноутбук',
      statuses: ['AVAILABLE', 'ASSIGNED', 'REPAIR', 'RETIRED'],
      attributes: [
        {
          key: 'serial_number',
          name: 'Серийный номер',
          kind: 'TEXT',
          required: true,
          is_unique: true,
          restricted: false,
          options: [],
        },
        {
          key: 'ram_gb',
          name: 'Память',
          kind: 'NUMBER',
          required: false,
          is_unique: false,
          restricted: false,
          options: [],
        },
        {
          key: 'enabled',
          name: 'Включён',
          kind: 'BOOLEAN',
          required: true,
          is_unique: false,
          restricted: false,
          options: [],
        },
      ],
    },
  ],
}
test('S3-01 схема сохраняет опции с пробелами и запятыми и не допускает повторных ключей', () => {
  assert.equal(assetSchemaProblem(definition), null)
  const copy = structuredClone(definition)
  const item = copy.types[0]!
  item.statuses.push('AVAILABLE')
  assert.equal(assetSchemaProblem(copy), 'duplicateValue')
  item.statuses.pop()
  item.attributes.push({ ...item.attributes[0]! })
  assert.equal(assetSchemaProblem(copy), 'duplicateKey')
  item.attributes.pop()
  item.attributes[0]!.kind = 'ENUM'
  assert.equal(assetSchemaProblem(copy), 'serialRule')
  assert.equal(assetKeyValid('constructor'), false)
  assert.equal(assetKeyValid('prototype'), false)
  assert.equal(assetKeyValid('__proto__'), false)
  assert.equal(assetKeyValid('v2_User'), true)
  assert.deepEqual(listTokens('1,2 дюйма\r\nСиний и белый\n ', true), ['1,2 дюйма', 'Синий и белый'])
  assert.deepEqual(listTokens('AVAILABLE, ASSIGNED\nREPAIR'), ['AVAILABLE', 'ASSIGNED', 'REPAIR'])
})
test('S3-01 типы значений различают false, ноль, пустоту и неверные данные', () => {
  assert.equal(assetScalar('NUMBER', '0'), 0)
  assert.equal(assetScalar('NUMBER', 'NaN'), undefined)
  assert.equal(assetScalar('NUMBER', ''), null)
  assert.equal(assetScalar('BOOLEAN', 'false'), false)
  assert.equal(assetScalar('BOOLEAN', 'maybe'), undefined)
  assert.equal(assetScalar('DATE', '2027-02-29'), undefined)
  assert.equal(assetScalar('DATE', '2028-02-29'), '2028-02-29')
  assert.equal(assetScalar('ENUM', 'B', ['A']), undefined)
  assert.equal(assetScalar('ENUM', 'A', ['A']), 'A')
  assert.deepEqual(
    assetValues(definition.types[0]!.attributes, { serial_number: 'SN2', ram_gb: '0', enabled: 'false' }),
    { serial_number: 'SN2', ram_gb: 0, enabled: false },
  )
  assert.equal(assetValues(definition.types[0]!.attributes, { serial_number: 'SN2', enabled: '' }), null)
})
test('S3-02 PATCH не сбрасывает скрытые поля, владельца выданного актива и значения, которых нет в форме', () => {
  const row = {
    ...asset('A'),
    status: 'ASSIGNED',
    owner_id: 'p',
    attributes: { private_note: 'скрыто', ram_gb: 8, enabled: false },
  }
  assert.deepEqual(
    assetDifference(
      row,
      {
        type_id: 'laptop',
        asset_key: 'A',
        owner_id: null,
        status: 'AVAILABLE',
        attributes: { enabled: true },
      },
      ['enabled', 'ram_gb'],
    ),
    { attributes: { enabled: true, ram_gb: null } },
  )
})
function asset(id: string): AssetSummary {
  return {
    id,
    version: 1,
    project_id: 'project',
    schema_id: 's',
    type_key: 'Laptop',
    type_name: 'Ноутбук',
    type_id: 'laptop',
    asset_key: id,
    can_write: true,
    owner_id: null,
    owner_name: null,
    status: 'AVAILABLE',
    attributes: {},
  }
}
const edge = (id: string, target: string, direction: 'IN' | 'OUT' = 'OUT'): AssetLinkGroup => ({
  asset: asset(target),
  edges: [{ id, kind: 'USES', direction, managed: false }],
})
test('S3-01 граф раскрывает ровно запрошенные уровни и не возвращает вершины циклов и обрывов', () => {
  const root = asset('A')
  const pages = new Map([
    ['A', [edge('AB', 'B'), edge('AC', 'C')]],
    ['B', [edge('AB', 'A', 'IN'), edge('BD', 'D')]],
    ['C', [edge('CD', 'D')]],
    ['D', [edge('DA', 'A')]],
    ['hidden', [edge('hex', 'X')]],
  ])
  const all = assetGraph(root, pages)
  assert.deepEqual(
    all.map((row) => [row.asset.id, row.depth]),
    [
      ['A', 0],
      ['B', 1],
      ['C', 1],
      ['D', 2],
    ],
  )
  assert.equal(all.find((row) => row.asset.id === 'D')!.links.length, 2)
  pages.delete('B')
  pages.delete('C')
  assert.deepEqual(
    assetGraph(root, pages).map((row) => row.asset.id),
    ['A', 'B', 'C'],
  )
})
test('S3-03 примеры AQL используют ключи доступной схемы', () => {
  assert.equal(
    assetQueryExample(definition.types[0]!),
    'type = "Laptop" AND status = "AVAILABLE" AND attr.ram_gb >= 16',
  )
  const view = structuredClone(definition.types[0]!)
  view.attributes[1]!.restricted = true
  assert.equal(assetQueryExample(view), 'type = "Laptop" AND status = "AVAILABLE"')
})
