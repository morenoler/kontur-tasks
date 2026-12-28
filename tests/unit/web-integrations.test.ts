import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expiry, secureReceiver, toggle, tokenStatus } from '../../apps/web/src/integration-model.js'

test('X2-01 окончание доступа учитывает местную дату владельца, время отзыва имеет приоритет', () => {
  assert.equal(expiry('2027-03-28', 'Europe/Berlin'), '2027-03-28T22:00:00.000Z')
  assert.equal(expiry('2027-10-31', 'Europe/Berlin'), '2027-10-31T23:00:00.000Z')
  assert.equal(expiry('2027-02-31', 'UTC'), undefined)
  assert.equal(expiry('', 'UTC'), undefined)
  assert.equal(expiry('2027-03-31', 'Invalid'), undefined)
  const at = new Date('2027-01-02T00:00:00Z').valueOf()
  assert.equal(tokenStatus({ expires_at: '2027-01-02T00:00:00Z', revoked_at: null }, at), 'expired')
  assert.equal(tokenStatus({ expires_at: '2027-01-02T00:00:01Z', revoked_at: null }, at), 'active')
  assert.equal(
    tokenStatus({ expires_at: '2027-01-02T00:00:00Z', revoked_at: '2027-01-01T10:00:00Z' }, at),
    'revoked',
  )
})

test('X2-01 X2-02 параметры согласия и предварительная проверка HTTPS-получателя', () => {
  assert.deepEqual(toggle(['a'], 'a', true), ['a'])
  assert.deepEqual(toggle(['a'], 'b', true), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a', false), ['b'])
  assert.ok(secureReceiver('https://hooks.example.org/notify'))
  for (const url of [
    'relative/path',
    'http://example.org',
    'https://user@example.org',
    'https://example.org/#123',
    'javascript:alert(1)',
  ])
    assert.ok(!secureReceiver(url))
})

test('X2-05 изолированное расширение принимает только число из родительского окна', () => {
  const parent = {},
    output = { textContent: '' }
  let dispatch: (event: object) => void = () => assert.fail()
  const window = {
    parent,
    location: { origin: 'https://example.test' },
    addEventListener: (type: string, handler: typeof dispatch) => {
      assert.equal(type, 'message')
      dispatch = handler
    },
  }
  runInNewContext(readFileSync('apps/web/public/blockers.js', 'utf8'), {
    window,
    document: { getElementById: () => output },
  })
  const valid = { source: parent, origin: 'https://example.test', data: { version: 1, blockers: 2 } }
  for (const event of [
    { ...valid, source: {} },
    { ...valid, origin: 'https://elsewhere.test' },
    ...[
      { version: 2, blockers: 2 },
      { version: 1, blockers: '3' },
      { version: 1, blockers: -1 },
      { version: 1, blockers: 2.5 },
      null,
    ].map((data) => ({ ...valid, data })),
  ]) {
    dispatch(event)
    assert.equal(output.textContent, '')
  }
  dispatch(valid)
  assert.equal(output.textContent, '2')
})
