import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { createMailer } from '../../packages/adapters/src/mail.js'
import { apiFixture } from '../fixtures/api.js'
import { drainAccountMail } from '../../apps/worker/src/account-mail.js'

test('A2-01 B1-02: local SMTP receives one reset message after a committed transaction, no plaintext token in storage', async (t) => {
  const f = await apiFixture(t)
  const smtp = createServer()
  const messages: string[] = []
  smtp.on('connection', (socket) => {
    socket.setEncoding('utf8')
    socket.write('220 local.test ready\r\n')
    let buffer = ''
    let mail: string[] | undefined
    socket.on('data', (data) => {
      buffer += data
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n')
        const line = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        if (mail) {
          if (line === '.') {
            messages.push(mail.join('\r\n'))
            mail = undefined
            socket.write('250 OK\r\n')
          } else mail.push(line)
        } else if (line === 'DATA') {
          mail = []
          socket.write('354 Start mail\r\n')
        } else if (line === 'QUIT') socket.end('221 bye\r\n')
        else socket.write('250 OK\r\n')
      }
    })
  })
  smtp.listen(0, '127.0.0.1')
  await once(smtp, 'listening')
  t.after(() => smtp.close())
  const address = smtp.address()
  assert.ok(address && typeof address !== 'string')
  const mailer = createMailer({
    ...f.config,
    MAIL_MODE: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: address.port,
  })
  const browser = f.browser()
  const response = await browser.send('/api/v1/auth/reset-requests', {
    method: 'POST',
    body: { email: 'ivan@north.test' },
  })
  assert.equal(response.statusCode, 202)
  assert.equal(messages.length, 0)
  await Promise.all([drainAccountMail(f.db, f.config, mailer), drainAccountMail(f.db, f.config, mailer)])
  assert.equal(messages.length, 1)
  assert.match(messages[0]!, /To: ivan@north.test/i)
  const row = await f.db.selectFrom('auth_tokens').selectAll().executeTakeFirstOrThrow()
  assert.equal(row.mail_attempt, 1)
  assert.ok(row.mail_sent_at)
  assert.doesNotMatch(messages[0]!, new RegExp(row.digest))
  assert.equal(await drainAccountMail(f.db, f.config, mailer), 0)
})

test('B1-01 B1-02: retry uses the same delivery id and does not send an expired link', async (t) => {
  const f = await apiFixture(t)
  const user = await f.login()
  const body = { email: 'retry@example.test', roles: ['member'] }
  assert.equal((await user.send('/invitations', { method: 'POST', body })).statusCode, 201)
  let id = ''
  assert.equal(
    await drainAccountMail(f.db, f.config, async (message) => {
      id = message.id
      throw new Error('test delivery outage')
    }),
    1,
  )
  const { withTenant } = await import('../../packages/db/src/index.js')
  const release = () =>
    withTenant(f.db, user.tenant, (tx) =>
      tx
        .updateTable('invitations')
        .set({ mail_after: new Date(0) })
        .execute(),
    )
  await release()
  let sent = ''
  await drainAccountMail(f.db, f.config, async (message) => {
    sent = message.id
  })
  assert.equal(sent, id)
  assert.ok(id)
  const r = await user.send('/invitations', {
    method: 'POST',
    body: { email: randomUUID() + '@example.test', roles: ['member'] },
  })
  assert.equal(r.statusCode, 201)
  await withTenant(f.db, user.tenant, (tx) =>
    tx
      .updateTable('invitations')
      .set({ expires_at: new Date(0) })
      .execute(),
  )
  assert.equal(await drainAccountMail(f.db, f.config, async () => assert.fail('stale link')), 0)
})

test('B1-02: demo button is hidden on an empty installation', async (t) => {
  const f = await apiFixture(t, { demo: true, seed: false })
  const user = f.browser()
  assert.deepEqual((await user.send('/api/v1/auth/options')).json(), { demo_enabled: false })
  assert.equal((await user.send('/api/v1/auth/demo', { method: 'POST' })).statusCode, 404)
})
