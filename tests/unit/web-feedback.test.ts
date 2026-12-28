import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fragmentBounds,
  fragmentKey,
  feedbackPath,
  itemPath,
  signalPath,
  quote,
} from '../../apps/web/src/feedback-model.js'

test('S4-05: диапазон выделения UTF-16 переводится в кодовые точки неизменной редакции с CRLF', () => {
  const text = '📦\r\nслово 🚀 и е\u0308'
  assert.deepEqual(fragmentBounds(text, 0, 2), { start: 0, end: 1 })
  assert.deepEqual(fragmentBounds(text, 3, 8), { start: 3, end: 8 })
  assert.deepEqual(fragmentBounds(text, 2, 3), { start: 1, end: 3 })
  assert.deepEqual(fragmentBounds(text, 9, 11), { start: 9, end: 10 })
  assert.deepEqual(fragmentBounds(text, 14, 16), { start: 13, end: 15 })
  assert.equal(fragmentBounds(text, 0, 1), null)
  assert.equal(fragmentBounds(text, 0, 0), null)
  assert.equal(fragmentBounds(text, 2, 50), null)
  assert.equal(quote(text, 9, 10), '🚀')
  assert.equal(quote(text, 13, 15), 'е\u0308')
  assert.equal(quote(text, 1, 3), '\r\n')
  assert.equal(quote('a'.repeat(4001), 0, 4001), '')
  for (const [a, b] of [
    [-1, 1],
    [0, 0],
    [3, 1],
    [4, 6],
    [0.5, 1],
  ] as const)
    assert.equal(quote('x', a, b), '')
  assert.equal(fragmentKey({ item_id: 'a', revision: 2, start: 0, end: 1 }), 'a/2/0/1')
  assert.equal(feedbackPath('AD/1'), '/discovery/AD%2F1/feedback')
  assert.equal(itemPath('a/b'), '/feedback/items/a%2Fb')
  assert.equal(signalPath('b'), '/feedback/signals/b')
})
