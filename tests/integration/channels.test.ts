import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import push from 'web-push'
import { apiFixture, smoke } from '../fixtures/api.js'
import { withTenant } from '../../packages/db/src/index.js'
import { seedProjects, smokeProjects as project } from '../../packages/db/src/seed-projects.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { channelHandlers } from '../../apps/worker/src/channels.js'
import { deliverDigests } from '../../apps/worker/src/digests.js'
import type { Message } from '../../packages/adapters/src/mail.js'
import type { PushMessage } from '../../packages/adapters/src/web-push.js'

const device = '/push-subscription'
const post = (body: unknown) => ({ body, method: 'POST' as const, key: randomUUID() })
const remove = (version = 1) => ({ method: 'DELETE' as const, version })
async function scenario(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const { publicKey, privateKey } = push.generateVAPIDKeys()
  Object.assign(f.config, { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey })
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  const browser = {
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/' + randomUUID(),
    keys: { auth: randomBytes(16).toString('base64url'), p256dh: push.generateVAPIDKeys().publicKey },
  }
  const baseline = (await ivan.send(device)).json()
  assert.equal(baseline.public_key, publicKey)
  assert.equal(baseline.subscription, null)
  const assign = async () => {
    const created = await anna.send(
      '/projects/' + project.north + '/issues',
      post({
        summary: 'Начисление за ноябрь',
        type_id: project.bug,
        assignee_id: smoke.ivan,
        description: '@[Иван](user:' + smoke.ivan + ')',
      }),
    )
    assert.equal(created.statusCode, 201, created.body)
    return created.json()
  }
  async function settings(preferences: Record<string, unknown>) {
    const me = await ivan.send('/api/v1/me')
    const patch = await ivan.send('/api/v1/me', {
      method: 'PATCH',
      version: me.json().user.version,
      body: { timezone: 'UTC', preferences },
    })
    assert.equal(patch.statusCode, 200, patch.body)
  }
  const mail: Message[] = [],
    mobile: PushMessage[] = []
  const run = async (instant = '2030-01-01T10:00Z', status = 201) => {
    const handlers = channelHandlers(
      f.db,
      f.config.WEB_ORIGIN,
      async (m) => {
        mail.push(m)
      },
      async (p) => {
        mobile.push(p)
        return status
      },
      () => new Date(instant),
    )
    return drainOnce(f.db, { tenantId: smoke.north, maxPerTenant: 100, handlers })
  }
  return { ...f, anna, ivan, browser, assign, settings, mail, mobile, run }
}

test('X1-07 W2-04 X2-04: explicit channels, encrypted device data, one message per event, no private text on lock screen', async (t) => {
  const { db, anna, ivan, assign, browser, mail, mobile, settings, run, logs } = await scenario(t)
  await assign()
  await run()
  assert.equal(mail.length + mobile.length, 0)
  assert.equal(
    (await ivan.send(device, post({ ...browser, endpoint: 'https://127.0.0.1/test' }))).statusCode,
    422,
  )
  const action = post(browser)
  const response = await ivan.send(device, action)
  assert.equal(response.statusCode, 201, response.body)
  const id = response.json().id
  assert.deepEqual((await ivan.send(device, action)).json(), response.json())
  assert.equal((await ivan.send(device)).json().subscription.id, id)
  assert.equal((await anna.send(device + '/' + id, remove())).statusCode, 404)
  assert.equal((await ivan.send(device + '/' + id, remove(55))).statusCode, 412)
  await settings({ email: true })
  const issue = await assign()
  await Promise.all([run(), run()])
  await run()
  assert.equal(mail.length, 1)
  assert.equal(mail[0]!.to, 'ivan@north.test')
  assert.ok(mail[0]!.text.includes('/t/north/i/' + issue.key))
  assert.equal(mobile.length, 1)
  assert.equal(mobile[0]!.id, id)
  assert.ok(!mobile[0]!.body.includes(issue.summary))
  assert.equal((await ivan.send('/notifications')).json().data.length, 2)
  const rows = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('notifications')
      .select('channel')
      .where('issue_id', '=', issue.id)
      .orderBy('channel')
      .execute(),
  )
  assert.deepEqual(
    rows.map((x) => x.channel),
    ['EMAIL', 'IN_APP', 'PUSH'],
  )
  const evidence = JSON.stringify([response.json(), logs, mobile[0]!.secret])
  for (const entry of [browser.endpoint, browser.keys.auth, browser.keys.p256dh])
    assert.ok(!evidence.includes(entry))
  assert.equal((await ivan.send(device + '/' + id, remove())).statusCode, 204)
  assert.equal((await ivan.send(device)).json().subscription, null)
})

test('X1-07 W2-04: quiet hours release lease without spending retries, access and subscription checked before dispatch', async (t) => {
  const { db, ivan, assign, settings, browser, mail, mobile, run } = await scenario(t)
  await settings({ email: true, quiet_hours: { start: '22:00', end: '08:00' } })
  const subscribed = await ivan.send(device, post(browser))
  const issue = await assign()
  await run('2030-01-01T23:00Z')
  assert.equal(mail.length + mobile.length, 0)
  const pending = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('deliveries')
      .select(['attempt', 'next_at', 'state'])
      .where('consumer', 'like', 'notice-%')
      .execute(),
  )
  assert.equal(pending.length, 2)
  for (const d of pending) {
    assert.equal(d.state, 'PENDING')
    assert.equal(d.attempt, 0)
    assert.equal(d.next_at.toISOString(), '2030-01-02T08:00:00.000Z')
  }
  const replacement = await ivan.send(device, post(browser))
  assert.notEqual(replacement.json().id, subscribed.json().id)
  await withTenant(db, smoke.north, (tx) =>
    tx
      .updateTable('deliveries')
      .set({ next_at: new Date(0) })
      .where('consumer', 'like', 'notice-%')
      .execute(),
  )
  await run()
  assert.equal(mail.length, 1)
  assert.equal(mobile.length, 0)
  assert.ok(mail[0]!.text.includes(issue.key))
  await assign()
  await run('2030-01-01T10:00Z', 410)
  assert.equal((await ivan.send(device)).json().subscription, null)
  assert.equal(mobile.length, 1)
  await assign()
  await settings({ email: false })
  await run()
  assert.equal(mail.length, 2)
  await settings({ email: true })
  await assign()
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('memberships').set({ state: 'DISABLED' }).where('user_id', '=', smoke.ivan).execute(),
  )
  await run()
  assert.equal(mail.length, 2)
})

test('W4-06 X1-07: digest mail links to the original filter and rechecks access after scheduling', async (t) => {
  const { db, anna, assign, settings, mail, run } = await scenario(t)
  await settings({ email: true })
  const issue = await assign()
  await run()
  mail.length = 0
  const filter = (
    await anna.send(
      '/filters',
      post({ name: 'Дайджест', jql: 'project=SHOP ORDER BY issue', columns: ['key', 'summary'] }),
    )
  ).json()
  const path = '/filters/' + filter.id
  const grant = (version: number, active: boolean) =>
    anna.send(path + '/grants', {
      method: 'PUT',
      version,
      body: { grants: active ? [{ role: 'VIEW', subject_id: smoke.ivan }] : [] },
    })
  assert.equal((await grant(1, true)).statusCode, 200)
  const sub = await anna.send(
    path + '/subscriptions',
    post({
      recipient_id: smoke.ivan,
      timezone: 'UTC',
      schedule: { time: '08:00', weekdays: [1, 2, 3, 4, 5, 6, 7] },
      send_empty: false,
    }),
  )
  assert.equal(sub.statusCode, 201, sub.body)
  const at = new Date(sub.json().next_at)
  await deliverDigests(db, at)
  await run()
  assert.equal(mail.length, 1)
  assert.ok(mail[0]!.text.includes(issue.summary))
  assert.ok(mail[0]!.text.includes('/search?filter_id=' + filter.id))
  await deliverDigests(db, new Date(+at + 86400000))
  assert.equal((await grant(2, false)).statusCode, 200)
  await run()
  assert.equal(mail.length, 1)
})
