import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  createProviderTransport,
  type ProviderAction,
} from '../../packages/adapters/src/provider-requests.js'

test('X2-04 P4-05: vendor destinations are fixed, receive only the target content and cannot redirect a service credential', async () => {
  const auth = { external_account: randomUUID(), access_token: randomUUID() }
  const signal = new AbortController().signal,
    key = randomUUID()
  const send = (
    action: ProviderAction,
    response: unknown,
    status = 200,
    inspect?: (target: string, body: Record<string, unknown>) => void,
  ) =>
    createProviderTransport(async (target, options) => {
      assert.equal(options?.method, 'POST')
      assert.equal(options?.redirect, 'manual')
      const headers = new Headers(options?.headers)
      assert.equal(headers.get('Authorization'), 'Bearer ' + auth.access_token)
      assert.equal(headers.get('X-Delivery-Id'), key)
      const sent = JSON.parse(String(options?.body))
      assert.equal(String(options?.body).includes(auth.access_token), false)
      inspect?.(String(target), sent)
      return Response.json(response, { status })
    })(action, key, signal)
  const draft: ProviderAction = {
    provider: 'CONFLUENCE',
    destination: '123',
    content: '<img src=x>',
    title: 'Release',
    format: 'MARKDOWN',
    auth,
  }
  const ok = {
    id: '789',
    status: 'draft',
    _links: { base: 'https://demo.atlassian.net/wiki', webui: '/wiki/spaces/OPS/pages/789' },
  }
  const result = await send(draft, ok, 201, (url, body) => {
    assert.equal(
      url,
      'https://api.atlassian.com/ex/confluence/' + auth.external_account + '/wiki/api/v2/pages',
    )
    assert.equal(body.status, 'draft')
    assert.deepEqual(body.body, { representation: 'storage', value: '<pre>&lt;img src=x&gt;</pre>' })
  })
  assert.equal(result.url, 'https://demo.atlassian.net/wiki/spaces/OPS/pages/789')
  await assert.rejects(
    send(draft, {
      ...ok,
      _links: { base: 'https://demo.atlassian.net', webui: 'https://evil.example.org/' },
    }),
    /Unverified/,
  )
  await assert.rejects(send(draft, { ...ok, status: 'current' }))
  await assert.rejects(send({ ...draft, destination: '../unsafe' }, ok), /VALIDATION_ERROR/)
  await assert.rejects(send({ ...draft, content: 'x'.repeat(1024 * 1024) }, ok), /PAYLOAD_TOO_LARGE/)
  await assert.rejects(send(draft, { x: 'a'.repeat(1024 * 1024) }), /too large/)
  const teams: ProviderAction = {
    provider: 'TEAMS',
    destination: '19:channel-14@thread.tacv2',
    content: 'Оплата',
    auth,
  }
  assert.equal(
    (
      await send(teams, {}, 201, (url, body) => {
        assert.ok(url.startsWith('https://graph.microsoft.com/v1.0/teams/'))
        assert.deepEqual(body.body, { contentType: 'text', content: 'Оплата' })
      })
    ).status,
    201,
  )
  assert.equal((await send(teams, {}, 302)).status, 302)
  const slack: ProviderAction = {
    provider: 'SLACK',
    destination: 'C123',
    content: '<!channel> & Оплата',
    auth,
  }
  assert.equal(
    (
      await send(slack, { ok: true }, 200, (url, body) => {
        assert.equal(url, 'https://slack.com/api/chat.postMessage')
        assert.equal(body.text, '&lt;!channel&gt; &amp; Оплата')
        assert.equal(body.mrkdwn, false)
      })
    ).status,
    200,
  )
  assert.equal((await send(slack, { ok: false, error: 'ratelimited' })).status, 429)
  assert.equal((await send(slack, { ok: false, error: 'channel_not_found' })).status, 422)
})
