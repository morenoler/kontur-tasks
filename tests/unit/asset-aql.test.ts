import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { parseAql } from '../../packages/domain/src/asset-aql-parser.js'
import { compileAql } from '../../packages/domain/src/asset-aql.js'
import { assetDefinition } from '../fixtures/assets.js'
import type { AssetSchema } from '../../packages/contracts/src/assets.js'

test('S3-03: syntax, escaped text, precedence and parser budgets', () => {
  const term = (field: string) => ({ field, op: 'EMPTY', values: [] })
  assert.deepEqual(parseAql('type IS EMPTY or status IS EMPTY aNd not owner is empty'), {
    op: 'OR',
    items: [term('type'), { op: 'AND', items: [term('status'), { op: 'NOT', item: term('owner') }] }],
  })
  assert.deepEqual(parseAql('attr.label = "🌍, \\"B\\"!"'), {
    field: 'attr.label',
    op: '=',
    values: [{ kind: 'string', raw: '🌍, "B"!' }],
  })
  for (const expression of [
    '',
    'type',
    'attr. = 2',
    '__proto__ = "x"',
    'someAttr IS EMPTY',
    'type IS NOT EMPTY',
    'type in ()',
    'type in ("Laptop"',
    'type IN ("Laptop",)',
    'attr.value = "\\u0000"',
    'attr.value = "\\uD800"',
    'type = "bad\\z"',
    'type="unterminated',
    'type = "two" "literals"',
    '(type IS EMPTY',
    'type = "X";',
    'type == "x"',
    'owner = anyone',
    'type = 1e4',
    'attr.latency = 16.8.4',
    'NOT '.repeat(17) + 'type IS EMPTY',
    'type IS EMPTY OR '.repeat(65) + 'status IS EMPTY',
    ' '.repeat(8193),
  ])
    assert.throws(() => parseAql(expression), { code: 'VALIDATION_ERROR' }, expression)
})
test('S3-03: validate all branches, disambiguate multiple type definitions, enforce value types and bounds', () => {
  const base = assetDefinition(randomUUID())
  base.types[1]!.attributes.push({ ...base.types[0]!.attributes[1]!, kind: 'TEXT' })
  const schema: AssetSchema = {
    ...base,
    id: randomUUID(),
    version: 1,
    can_manage: true,
    can_write: true,
    types: base.types.map((t) => ({
      ...t,
      id: randomUUID(),
      attributes: t.attributes.map((f) => ({ ...f, id: randomUUID() })),
    })),
  }
  const build = (s: string) => compileAql(schema, parseAql(s))
  for (const q of [
    'attr.ram_gb > 1',
    'type="Laptop" AND attr.ram_gb = 9007199254740992',
    'type="Laptop" OR attr.ram_gb > 1',
    'type="Screen" AND attr.encrypted IS EMPTY',
    'type="Screen" AND attr.ram_gb = 4',
    'attr.purchased > 5',
    'attr.purchased = "today"',
    'attr.encrypted = "false"',
    'attr.model = "not in choices"',
    'attr.serial_number IN (2)',
    'type="Screen" AND status = "ASSIGNED"',
    'type="Laptop" OR invalid = true',
    'type="Laptop" OR attr.unknown = true',
  ])
    assert.throws(() => build(q), { code: 'VALIDATION_ERROR' }, q)
  assert.ok(
    build(
      '(attr.ram_gb <= -0.5 AND type = "Laptop") OR (type IN ("Screen") AND attr.ram_gb = "ok")',
    ).keys.has('attrs'),
  )
  assert.ok(build('type="Laptop" AND type="Screen"').keys.has('type'))
})
