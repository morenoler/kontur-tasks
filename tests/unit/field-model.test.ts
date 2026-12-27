import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fieldInput, fieldPatch, instantValue, localMinute } from '../../apps/web/src/field-model.js'
import type { DisplayField } from '../../packages/contracts/src/fields.js'

test('B3-05 B2-04: field editor reads the profile time zone, handles fractional offsets and rejects a daylight saving gap', () => {
  assert.equal(localMinute('2027-02-28T23:30:00Z', 'Asia/Kathmandu'), '2027-03-01T05:15')
  assert.equal(instantValue('2027-03-01T05:15', 'Asia/Kathmandu'), '2027-02-28T23:30:00.000Z')
  assert.equal(instantValue('2027-03-14T02:40', 'America/New_York'), undefined)
  assert.equal(instantValue('2027-03-14T03:40', 'America/New_York'), '2027-03-14T07:40:00.000Z')
  assert.equal(instantValue('', 'Europe/Moscow'), null)
  assert.equal(instantValue('NaN', 'UTC'), undefined)
})
test('B3-05 W1-03: only modified writable fields are sent, false and zero are valid, untouched instants retain their seconds', () => {
  const base = { name: 'Поле', position: 1, options: [], required: true, writable: true }
  const fields: DisplayField[] = [
    { ...base, id: 'n', kind: 'NUMBER', value: 15 },
    { ...base, id: 'a', kind: 'CHECKBOX', value: null },
    { ...base, id: 'b', kind: 'LONG_TEXT', value: 'text', writable: false },
    { ...base, id: 't', kind: 'DATETIME', value: '2027-03-01T01:25:40.237Z' },
    { ...base, id: 'url', kind: 'URL', value: null, required: false },
    { ...base, id: 's', kind: 'MULTI_SELECT', value: ['a'] },
  ]
  const zone = 'Europe/Moscow'
  assert.equal(fieldInput(fields[3]!, zone), '2027-03-01T04:25')
  assert.deepEqual(
    fieldPatch(fields, { t: '2027-03-01T04:25', a: false, n: '0', b: 'change', extra: 1 }, zone),
    { body: { custom_fields: { n: 0, a: false } }, errors: {} },
  )
  assert.deepEqual(fieldPatch(fields, { n: '15,00', a: true, url: 'javascript:alert(1)' }, zone), {
    body: { custom_fields: { a: true } },
    errors: { url: 'invalid' },
  })
  assert.deepEqual(fieldPatch(fields, { n: 'one', s: [], t: '' }, zone).errors, {
    n: 'invalid',
    a: 'required',
    s: 'required',
    t: 'required',
  })
  assert.equal(
    fieldPatch(fields, { t: '2027-02-02T12:25', a: true }, zone).body.custom_fields!.t,
    '2027-02-02T09:25:00.000Z',
  )
})
