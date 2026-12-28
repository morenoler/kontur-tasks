import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { AssetType, AssetAttribute } from '../../packages/contracts/src/assets.js'
import { assetImportOperations, type AssetImport } from '../../packages/contracts/src/asset-imports.js'
import { inventoryTable, maxSnapshotLength } from '../../packages/contracts/src/asset-transfer-options.js'
import { normalizeImport } from '../../packages/domain/src/asset-import-normalize.js'
import { Problem } from '../../packages/domain/src/errors.js'

function field(key: string, kind: AssetAttribute['kind'] = 'TEXT'): AssetAttribute {
  return {
    id: randomUUID(),
    key,
    kind,
    name: key,
    required: false,
    is_unique: key === 'serial_number',
    restricted: false,
    options: [],
  }
}
const type: AssetType = {
  id: randomUUID(),
  key: 'Laptop',
  name: 'Ноутбук',
  statuses: ['AVAILABLE', 'REPAIR'],
  attributes: [
    field('serial_number'),
    field('ram_gb', 'NUMBER'),
    field('storage', 'NUMBER'),
    field('user', 'USER'),
    field('parent', 'OBJECT'),
    field('encrypted', 'BOOLEAN'),
    field('notes'),
  ],
}
const defaults: AssetImport = {
  schema_id: randomUUID(),
  source_id: randomUUID(),
  type_id: type.id,
  format: 'CSV',
  content: 'Key;Serial;RAM\nabc;AB-1;1024',
  delimiter: ';',
  mapping: {
    external_id: 'Key',
    attributes: {
      serial_number: { column: 'Serial' },
      ram_gb: { column: 'RAM', unit: { from: 'MiB', to: 'GiB' } },
    },
  },
}
const parse = (input: Partial<AssetImport>) => normalizeImport({ ...defaults, ...input }, type)

test('S3-04: CSV and JSON normalize units, localized booleans, Unicode and serial numbers consistently', () => {
  const text =
    '\ufeffKey;Serial;RAM;Encrypted;Status;Person;Parent;Owner;Note;Unused\r\n" Ａ ";ab– 1;1536 MiB; ДА ;repair;AbC;DEF; AA ;" две;строки\nвторой ряд ";omit\r\nB;BB-02;"1,5";0;available;;;No;;'
  const mapping = {
    ...defaults.mapping,
    status: 'Status',
    owner_id: 'Owner',
    attributes: {
      ...defaults.mapping.attributes,
      encrypted: { column: 'Encrypted' },
      user: { column: 'Person' },
      parent: { column: 'Parent' },
      notes: { column: 'Note' },
    },
  }
  const { incoming, unmapped } = parse({ content: text, mapping })
  assert.deepEqual(unmapped, ['Unused'])
  assert.deepEqual(
    incoming.map((v) => v.error),
    [null, null],
  )
  assert.equal(incoming[0]!.external_id, 'A')
  assert.deepEqual(incoming[0]!.patch, {
    status: 'REPAIR',
    owner_id: 'aa',
    attributes: {
      serial_number: 'AB1',
      ram_gb: 1.5,
      encrypted: true,
      user: 'abc',
      parent: 'def',
      notes: 'две;строки\nвторой ряд',
    },
  })
  assert.equal(incoming[1]!.patch.attributes!.ram_gb, 1.5 / 1024)
  assert.equal(incoming[1]!.patch.attributes!.encrypted, false)
  assert.equal(incoming[1]!.patch.attributes!.notes, null)
  assert.ok(incoming[0]!.normalized.some((v) => v.field === 'ram_gb' && v.output === '1.5 GiB'))
  const json = parse({
    format: 'JSON',
    content: JSON.stringify([
      { Key: ' A ', Serial: 'AB—1', RAM: 1536 },
      { Key: 'B', RAM: null },
      { Key: 'C' },
    ]),
  })
  assert.equal(json.incoming[0]!.serial, incoming[0]!.serial)
  assert.equal(json.incoming[0]!.patch.attributes!.ram_gb, 1.5)
  assert.equal(json.incoming[1]!.patch.attributes!.ram_gb, null)
  assert.deepEqual(json.incoming[2]!.patch.attributes, {})
  const inferred = parse({
    content: 'Key;RAM\nA;2560 MB',
    mapping: { external_id: 'Key', attributes: { ram_gb: { column: 'RAM' } } },
  })
  assert.equal(inferred.incoming[0]!.patch.attributes!.ram_gb, 2.56)
})

test('AC-S3-02: flag both sides of duplicate serial and external-key conflicts before applying any row', () => {
  const { incoming } = parse({
    content: 'Key;Serial;RAM\nK1;AS-001;1\nK2;ＡＳ ００１;2\n XX ;X1;3\nXX;X2;4\n;TT;1',
  })
  assert.deepEqual(
    incoming.map((r) => r.error),
    [
      'SERIAL_CONFLICT',
      'SERIAL_CONFLICT',
      'DUPLICATE_EXTERNAL_ID',
      'DUPLICATE_EXTERNAL_ID',
      'INVALID_EXTERNAL_ID',
    ],
  )
})

test('S3-04: malformed mappings, values and files do not silently become inventory', () => {
  assert.deepEqual(
    parse({ content: 'Key;Serial;RAM\nA;A;bad\nB;B;2048 KB\nC;C;1e999\nD;D;10 cubits' }).incoming.map(
      (r) => r.error,
    ),
    ['EXPECTED_NUMBER', 'INVALID_UNIT', 'EXPECTED_NUMBER', 'INVALID_UNIT'],
  )
  assert.equal(
    parse({ mapping: { external_id: 'Key', attributes: { encrypted: { column: 'Serial' } } } }).incoming[0]!
      .error,
    'EXPECTED_BOOLEAN',
  )
  for (const [changes, code] of [
    [{ content: '[', format: 'JSON' }, 'INVALID_JSON'],
    [{ content: 'Key;Nope\nK;N' }, 'INVALID_MAPPING'],
    [{ mapping: { ...defaults.mapping, status: 'RAM' } }, 'INVALID_MAPPING'],
    [{ mapping: { external_id: 'Key', attributes: { fake: { column: 'Serial' } } } }, 'UNKNOWN_ATTRIBUTE'],
    [
      {
        mapping: {
          external_id: 'Key',
          attributes: { serial_number: { column: 'Serial', unit: { from: 'B', to: 'GB' } } },
        },
      },
      'INVALID_UNIT',
    ],
  ] as const) {
    assert.throws(
      () => parse(changes),
      (e) => e instanceof Problem && e.errors?.[0]?.code === code,
    )
  }
  for (const value of [
    [],
    [true],
    [{}],
    [{ a: { b: 1 } }],
    [{ a: [1] }],
    [{ a: '\0' }],
    [{ '  ': true }],
    [{ x: true, ' x ': false }],
    [Object.fromEntries(Array.from({ length: 129 }, (_, i) => ['k' + i, true]))],
  ]) {
    assert.throws(() => inventoryTable({ format: 'JSON', content: JSON.stringify(value) }))
  }
  assert.throws(() => inventoryTable({ format: 'JSON', content: ' '.repeat(maxSnapshotLength + 1) }))
  assert.deepEqual(
    inventoryTable({ format: 'JSON', content: '[{"__proto__":"text","constructor":false}]' }).headers,
    ['__proto__', 'constructor'],
  )
  assert.ok(assetImportOperations.some((op) => op.id === 'asset.snapshot'))
})
