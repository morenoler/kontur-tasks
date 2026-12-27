import assert from 'node:assert/strict'
import { argon2 } from 'node:crypto'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { hashPassword, validPassword, verifyPassword } from '../../packages/domain/src/password.js'

test('B1-02: password length counts Unicode characters without trimming or truncation', async () => {
  for (const count of [11, 12, 128, 129]) {
    const expected = count >= 12 && count <= 128
    assert.equal(validPassword('🍋'.repeat(count)), expected)
    assert.equal(validPassword('Я'.repeat(count)), expected)
  }
  assert.equal(validPassword('a'.repeat(11) + ' '), true)
  assert.equal(validPassword('a'.repeat(11) + '\ud800'), false)
  await assert.rejects(hashPassword('short'), RangeError)
  await assert.rejects(hashPassword('a'.repeat(129)), RangeError)
  const input = 'пароль-тест-🌏  '
  const hash = await hashPassword(input)
  assert.ok(await verifyPassword(input, hash))
  assert.ok(!(await verifyPassword(input.trimEnd(), hash)))
})

test('B1-02: PHC values use native Argon2id, independent salts and a verifiable tag', async () => {
  const input = '123456789012'
  const first = await hashPassword(input)
  const second = await hashPassword(input)
  assert.notEqual(first, second)
  assert.ok(!first.includes(input))
  assert.match(first, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/)
  const [, , , , salt, tag] = first.split('$')
  const nonce = Buffer.from(salt!, 'base64')
  assert.equal(nonce.length, 16)
  const native = await promisify(argon2)('argon2id', {
    message: input,
    nonce,
    parallelism: 1,
    passes: 2,
    memory: 19456,
    tagLength: 32,
  })
  assert.deepEqual(native, Buffer.from(tag!, 'base64'))
  assert.ok(await verifyPassword(input, first))
  assert.ok(!(await verifyPassword(input + 'x', first)))
})

test('B1-02: missing users, invalid PHC fields and unsupported versions never authenticate', async () => {
  const input = 'Проверка-формата-01'
  const valid = await hashPassword(input)
  for (const invalid of [
    '',
    valid.slice(0, -1),
    valid + '=',
    valid.replace('v=19', 'v=16'),
    valid.replace('m=19456', 'm=0'),
  ]) {
    assert.equal(await verifyPassword(input, invalid), false)
  }
  assert.equal(await verifyPassword('short', valid), false)
})
