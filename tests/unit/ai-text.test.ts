import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sensitive, safeSuggestion, checkPrompt } from '../../packages/domain/src/ai-text.js'
import { Problem } from '../../packages/domain/src/errors.js'

test('X4-01 X4-04: exclude credentials in structured and pasted text, generated mentions and external links', () => {
  const unsafe = [
    'Authorization: Bearer synthetic',
    'пароль — НеНадо',
    'PASSWORD=test',
    'pass\u200bword=test',
    'https://example.invalid/download?signature=x',
    'api_key: test',
    'Cookie: a=b',
    'private_key = data',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'postgres://user:secret@host/db',
    'github_pat_' + 'abc'.repeat(12),
    'sk-' + 'p'.repeat(20),
    'токен: длинное значение',
    '{"client_secret":"test"}',
    'fox\u0000bar',
    'ab\u202Ecd',
    'x'.repeat(60),
    'Bearer fake-test-value',
    'eyJabcabcabc.abcd.efgh',
    'x\ud800',
  ]
  for (const text of unsafe) {
    assert.ok(sensitive(text))
    assert.throws(
      () => checkPrompt({ mode: 'SEARCH', targets: { project_id: 'p' }, instruction: text }),
      Problem,
    )
  }
  for (const value of [
    '@everyone',
    '[@u](https://outside.invalid)',
    'javascript:alert',
    '<script>',
    'www.example.test',
    '![image](url)',
  ])
    assert.equal(safeSuggestion(value), false)
  for (const value of [
    'Проверьте заказ',
    'line one\nline two',
    'Итог · 5 ч',
    'Время ожидания 👍',
    'SHOP-123',
  ])
    assert.ok(safeSuggestion(value))
})
