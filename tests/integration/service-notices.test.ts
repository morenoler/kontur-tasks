import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mailTest } from '../fixtures/service-mail.js'
import { serviceFixture } from '../fixtures/service.js'
import { post } from '../fixtures/workflow.js'
import { smoke } from '../fixtures/api.js'

test('S1-03 AC-S1-02: check portal membership again before delayed email and never expose an internal comment', async (t) => {
  const f = await serviceFixture(t)
  const { settings, mail, send } = await mailTest(f)
  const request = await f.create()
  const shared = await f.customer.send('/portal/help/requests/' + request.id + '/share', {
    method: 'PUT',
    version: request.version,
    body: { shared_org_id: f.org_id },
  })
  assert.equal(shared.statusCode, 200, shared.body)
  const reply = async (visibility: 'SHARED' | 'INTERNAL') => {
    const sent = await f.agent.send(
      '/service/requests/' + request.id + '/replies',
      post({ visibility, body: 'Только в приложении', attachment_ids: [] }),
    )
    assert.equal(sent.statusCode, 201, sent.body)
    return sent.json().id as string
  }
  await reply('INTERNAL')
  await reply('SHARED')
  const recipients = await f.run(smoke.anna, (tx) =>
    tx.selectFrom('portal_notices').select('user_id').where('request_id', '=', request.id).execute(),
  )
  assert.deepEqual(recipients.map((r) => r.user_id).sort(), [f.customer_id, f.second_id].sort())
  const removed = await f.admin.send('/service/organizations/' + f.org_id, {
    method: 'PUT',
    version: f.org.version,
    body: { name: f.org.name, active: true, user_ids: [f.customer_id] },
  })
  assert.equal(removed.statusCode, 200, removed.body)
  await send()
  await send()
  assert.equal(mail.length, 1)
  assert.equal(mail[0]!.to, f.customer_email)
  assert.ok(!JSON.stringify(mail).includes('Только в приложении'))
  assert.ok(mail[0]!.text.includes('/portal/help/requests/' + request.id))
  await reply('SHARED')
  await settings({ email: true, participating: false })
  await send()
  assert.equal(mail.length, 1)
  await settings({ email: true })
  const deleted = await reply('SHARED')
  const remove = await f.agent.send('/comments/' + deleted, { method: 'DELETE', version: 1 })
  assert.equal(remove.statusCode, 204, remove.body)
  await send()
  assert.equal(mail.length, 1)
  await settings({ email: true, quiet_hours: { start: '10:00', end: '13:00' } })
  await reply('SHARED')
  await send()
  assert.equal(mail.length, 1)
})
