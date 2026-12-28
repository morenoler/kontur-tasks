import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizedValue, convertValue } from '../../packages/domain/src/field-values.js'
import type { FieldKind, FieldValue } from '../../packages/contracts/src/fields.js'

test('B3-05: normalized input rejects coercion, invalid instants, unsafe links, blank lists and inactive choices', () => {
  const options = [
    { id: 'a', name: 'План', active: false },
    { id: 'b', name: 'Факт', active: true },
  ]
  const invalid: [FieldKind, FieldValue][] = [
    ['TEXT', 'a\nb'],
    ['TEXT', '💬'.repeat(256)],
    ['TEXT', 'a\0'],
    ['LONG_TEXT', 'c'.repeat(100001)],
    ['DATE', '0000-12-31'],
    ['DATETIME', '2026-01-01T12:00:00+99:99'],
    ['DATETIME', '0001-01-01T00:00:00+02:00'],
    ['DATETIME', 34],
    ['NUMBER', Number.MAX_SAFE_INTEGER + 1],
    ['NUMBER', Number.NaN],
    ['NUMBER', []],
    ['CHECKBOX', 1],
    ['CHECKBOX', ''],
    ['SINGLE_SELECT', ['b']],
    ['MULTI_SELECT', 'b'],
    ['MULTI_SELECT', ['a']],
    ['USER', 'guest'],
    ['URL', 'http://'],
    ['URL', 'https://user:pass@example.net/a'],
    ['URL', 'https://test.invalid/ a'],
    ['URL', 13],
  ]
  for (const [kind, value] of invalid)
    assert.equal(normalizedValue(kind, value, options), undefined, kind + ' ' + String(value).slice(0, 20))
  assert.equal(normalizedValue('TEXT', '  ', options), null)
  assert.equal(normalizedValue('TEXT', '💬'.repeat(255), options), '💬'.repeat(255))
  assert.equal(normalizedValue('MULTI_SELECT', [], options), null)
  assert.deepEqual(normalizedValue('MULTI_SELECT', ['b', 'a'], options, ['a']), ['a', 'b'])
  assert.equal(normalizedValue('SINGLE_SELECT', 'a', options, 'a'), 'a')
  assert.equal(normalizedValue('NUMBER', 0, []), 0)
  assert.equal(normalizedValue('URL', 'https://example.org/', []), 'https://example.org/')
})
test('B3-05: field conversion handles booleans, one-element lists, exact decimals and refuses precision loss', () => {
  const examples: [FieldValue, FieldKind, FieldValue | undefined][] = [
    [false, 'TEXT', 'false'],
    ['false', 'CHECKBOX', false],
    ['true', 'CHECKBOX', true],
    ['1', 'CHECKBOX', undefined],
    [['A'], 'LONG_TEXT', 'A'],
    [['A', 'B'], 'TEXT', undefined],
    ['01', 'NUMBER', undefined],
    ['-0.500', 'NUMBER', -0.5],
    ['2.000', 'NUMBER', 2],
    ['2.0000000000000001', 'NUMBER', undefined],
    ['1e2', 'NUMBER', undefined],
    [null, 'NUMBER', null],
    ['a', 'MULTI_SELECT', ['a']],
    [['a'], 'SINGLE_SELECT', 'a'],
    [['a', 'b'], 'SINGLE_SELECT', undefined],
  ]
  for (const [value, kind, expected] of examples)
    assert.deepEqual(convertValue(value, kind, [{ id: 'a', name: 'А', active: true }]), expected)
})
