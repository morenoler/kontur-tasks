import { test } from 'node:test'
import assert from 'node:assert/strict'
import { leadTime, previewBlocks } from '../../apps/web/src/delivery-model.js'
import {
  allowedDestination,
  pageId,
  serviceActions,
  developmentState,
} from '../../apps/web/src/provider-model.js'
import type { ServiceOption } from '../../packages/contracts/src/provider-actions.js'

test('P4-05 P4-06: безопасный текст в HTML и единицы времени поставки', () => {
  assert.deepEqual(
    previewBlocks(
      '<h1>Версия 2.2</h1><h2>Задачи</h2><ul><li>SHOP-42 · &lt;img src=bad&gt; &amp; &amp;lt;</li></ul><script>no</script>',
    ),
    [
      { kind: 'h1', value: 'Версия 2.2' },
      { kind: 'h2', value: 'Задачи' },
      { kind: 'li', value: 'SHOP-42 · <img src=bad> & &lt;' },
    ],
  )
  assert.equal(leadTime(null, 'ru'), null)
  assert.deepEqual(leadTime(0, 'en'), { value: '0', unit: 'seconds' })
  assert.deepEqual(leadTime(93, 'ru'), { value: '1,55', unit: 'minutes' })
  assert.deepEqual(leadTime(4 * 3600, 'ru'), { value: '4', unit: 'hours' })
})
test('X2-04: адрес Confluence и действия с сохранением ограничений пользователя и подключения', () => {
  assert.equal(pageId('https://demo.atlassian.net/wiki/spaces/OPS/pages/992/Title'), '992')
  for (const url of [
    'invalid',
    'https://fake.atlassian.net.example/wiki/pages/992',
    'https://user@example.atlassian.net/wiki/pages/992',
    'http://demo.atlassian.net/wiki/pages/992',
    'https://demo.atlassian.net/wiki/pages/2bad',
  ])
    assert.equal(pageId(url), '')
  for (const channel of ['C1', '19:abc@thread.tacv2']) assert.ok(allowedDestination(channel))
  for (const channel of ['', '..', '/channel', 'C1;user']) assert.ok(!allowedDestination(channel))
  const pages: ServiceOption = {
    id: 'a',
    name: 'Wiki',
    provider: 'CONFLUENCE',
    can_notify: false,
    can_link: true,
    can_write: false,
  }
  const chat: ServiceOption = { ...pages, id: 'b', provider: 'SLACK', can_notify: true, can_link: false }
  assert.deepEqual(serviceActions([pages, chat], ['issue.link', 'comment.shared']), {
    pages: [pages],
    chat: [chat],
  })
  assert.deepEqual(serviceActions([pages, chat], ['issue.transition']), { pages: [], chat: [] })
  assert.equal(developmentState('FAILED'), 'FAILED')
  assert.equal(developmentState('OTHER'), undefined)
})
