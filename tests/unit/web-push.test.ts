import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
type EventData = {
  data?: { json: () => unknown }
  notification?: { data: string; close: () => void }
  waitUntil: (work: Promise<void>) => void
}
test('X1-07 Web Push проверяет адрес, не передаёт внешние переходы и открывает задачу в своей организации', async () => {
  const listeners: Record<string, (event: EventData) => void> = {}
  const shown: { title: string; data: string; tag: string }[] = [],
    opened: string[] = []
  const origin = 'https://local.example'
  const self = {
    location: { origin },
    addEventListener: (type: string, handler: (typeof listeners)[string]) => {
      listeners[type] = handler
    },
    registration: {
      showNotification: async (title: string, config: { data: string; tag: string }) => {
        shown.push({ title, ...config })
      },
    },
    clients: {
      openWindow: async (url: string) => {
        opened.push(url)
      },
    },
  }
  runInNewContext(readFileSync('apps/web/public/push-worker.js', 'utf8'), { self, URL })
  const waitUntil = (job: Promise<void>) => {
    void job
  }
  const message = (url: string) =>
    listeners.push!({
      data: { json: () => ({ title: 'Контур задач', body: 'Открыть задачу', url, tag: 'id' }) },
      waitUntil,
    })
  for (const unsafe of [
    'https://elsewhere.test/t/north/i/A-42',
    '//elsewhere.test/t/north',
    '/t/north/../../login',
    'javascript:alert(1)',
    '/t/\\elsewhere.test/t/',
    '/profile',
  ])
    message(unsafe)
  listeners.push!({
    data: {
      json: () => {
        throw new Error()
      },
    },
    waitUntil,
  })
  listeners.push!({ waitUntil })
  assert.equal(shown.length, 0)
  message('/t/north/i/SHOP-42')
  assert.equal(shown[0]?.tag, 'id')
  assert.equal(shown[0]?.title, 'Контур задач')
  for (const data of ['https://private.example/t/x', shown[0]!.data]) {
    listeners.notificationclick!({ notification: { close: () => {}, data }, waitUntil })
  }
  assert.equal(opened.length, 1)
  assert.equal(new URL(opened[0]!, origin).href, origin + '/t/north/i/SHOP-42')
})
