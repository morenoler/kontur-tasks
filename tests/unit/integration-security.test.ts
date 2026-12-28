import { EventEmitter } from 'node:events'
import type { RequestOptions, request } from 'node:https'
import { createHookTransport } from '../../packages/adapters/src/integration-security.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  signWebhook,
  validateSignature,
  checkedEndpoint,
  publicAddress,
  resolveRecipient,
  sealSecrets,
  openSecrets,
} from '../../packages/adapters/src/integration-security.js'

test('X2-02 X2-03 AC-X2-01: bound signatures use unmodified UTF-8 bytes and the complete timestamp window', () => {
  const key = randomBytes(32).toString('base64url'),
    raw = Buffer.from('{ "summary": "отчёт" }\n'),
    at = 1700000000
  const signature = signWebhook(key, raw, at)
  assert.equal(
    signature,
    'sha256=' +
      createHmac('sha256', key)
        .update(Buffer.concat([Buffer.from(at + '.'), raw]))
        .digest('hex'),
  )
  const headers = { 'x-signature': signature, 'x-timestamp': String(at) }
  const check = (now: number, body = raw, sign = headers) =>
    validateSignature('WEBHOOK', key, body, sign, now)
  for (const delta of [0, 300, -300]) check(at + delta)
  for (const delta of [301, -301]) assert.throws(() => check(at + delta), /UNAUTHENTICATED/)
  assert.throws(() => check(at, Buffer.from(raw.toString().trim())), /UNAUTHENTICATED/)
  for (const value of ['', '000' + at, '123', '1.7e9', 'NaN', '-1', at + ' '])
    assert.throws(() => check(at, raw, { ...headers, 'x-timestamp': value }), /UNAUTHENTICATED/)
  assert.throws(() => check(at, raw, { ...headers, 'x-signature': 'sha256=deadbeef' }), /UNAUTHENTICATED/)
  const github = { 'x-hub-signature-256': 'sha256=' + createHmac('sha256', key).update(raw).digest('hex') }
  validateSignature('GITHUB', key, raw, github, at)
  assert.throws(() => validateSignature('GITHUB', key, raw, headers, at), /UNAUTHENTICATED/)
  const slack = {
    'x-slack-request-timestamp': String(at),
    'x-slack-signature':
      'v0=' +
      createHmac('sha256', key)
        .update('v0:' + at + ':')
        .update(raw)
        .digest('hex'),
  }
  validateSignature('SLACK', key, raw, slack, at)
  assert.throws(() => validateSignature('SLACK', key, raw, slack, at + 301), /UNAUTHENTICATED/)
  validateSignature('GITLAB', key, raw, { 'x-gitlab-token': key }, at)
  assert.throws(() => validateSignature('GITLAB', key, raw, {}, at), /UNAUTHENTICATED/)
})

test('X2-02: exact HTTPS allowlist, private and mixed DNS records never reach the transport', async () => {
  const good = 'https://hooks.example.org/notify?channel=sales'
  const hosts = 'hooks.example.org, alerts.example.org'
  assert.equal(checkedEndpoint(good, hosts).href, good)
  for (const endpoint of [
    'http://hooks.example.org/',
    'https://foo.hooks.example.org/',
    'https://hooks.example.org.evil.test/',
    'https://hooks.example.org:445/',
    'https://me:password@hooks.example.org/',
    'https://hooks.example.org/#secret',
    'https://127.0.0.1/',
    'https://localhost/',
    'https://service.internal/',
    'https://hooks.local/',
    'https://[::1]/',
    'file:///hooks',
    '?',
    'https://169.254.169.254/latest',
  ]) {
    assert.throws(
      () =>
        checkedEndpoint(
          endpoint,
          hosts + ',localhost,service.internal,hooks.local,127.0.0.1,[::1],169.254.169.254',
        ),
      /VALIDATION_ERROR/,
    )
  }
  assert.throws(() => checkedEndpoint(good, ''), /VALIDATION_ERROR/)
  for (const address of [
    '0.0.0.0',
    '127.0.0.1',
    '169.254.169.254',
    '10.20.21.22',
    '192.0.0.2',
    '192.168.10.1',
    '172.31.0.1',
    '100.100.100.200',
    '198.18.0.1',
    '203.0.113.3',
    '224.1.1.1',
    '255.255.255.255',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::a',
    'ff02::1',
    'fd00::1',
    '64:ff9b::a00:1',
    '2001:db8::1',
    '2002:7f00:1::1',
    'not an ip',
  ])
    assert.equal(publicAddress(address), false, address)
  for (const address of ['8.8.8.8', '2606:4700:4700::1111'])
    assert.equal(publicAddress(address), true, address)
  const recipient = checkedEndpoint(good, hosts)
  assert.equal(
    (await resolveRecipient(recipient, async () => [{ address: '8.8.8.8', family: 4 }])).address,
    '8.8.8.8',
  )
  await assert.rejects(
    resolveRecipient(recipient, async () => [
      { address: '8.8.8.8', family: 4 },
      { address: 'fd00::1', family: 6 },
    ]),
    /VALIDATION_ERROR/,
  )
  await assert.rejects(
    resolveRecipient(recipient, async () => []),
    /VALIDATION_ERROR/,
  )
})

test('X2-01: encrypted service credentials remain scoped to one tenant and connection', () => {
  const tenant = randomUUID(),
    connection = randomUUID(),
    master = randomBytes(40).toString('base64url')
  const data = { signing_secret: randomBytes(32).toString('hex'), access_token: randomUUID() }
  const box = sealSecrets(master, tenant, connection, data)
  assert.equal(box.includes(data.signing_secret), false)
  assert.equal(box.includes(data.access_token), false)
  assert.notEqual(box, sealSecrets(master, tenant, connection, data))
  assert.deepEqual(openSecrets(master, tenant, connection, box), data)
  assert.throws(() => openSecrets(master, randomUUID(), connection, box))
  assert.throws(() => openSecrets(master, tenant, randomUUID(), box))
  assert.throws(() => openSecrets(master, tenant, connection, 'bogus'))
})

test('X2-02: the HTTPS adapter pins one address and checks the socket before writing any bytes', async () => {
  const url = new URL('https://hooks.example.org/api/report?scope=one')
  const body = Buffer.from('{"id":"payload"}'),
    headers = { 'X-Delivery-Id': randomUUID() }
  const signal = new AbortController().signal
  let actual = '8.8.8.8',
    status = 204,
    trusted = true
  let writes = 0,
    opens = 0
  const connect = ((
    options: RequestOptions,
    finish: (response: { statusCode: number; destroy: () => void }) => void,
  ) => {
    opens++
    assert.equal(options.servername, url.hostname)
    assert.equal(options.hostname, '8.8.8.8')
    assert.equal(options.path, url.pathname + url.search)
    assert.equal(options.agent, false)
    assert.equal(options.rejectUnauthorized, true)
    assert.equal(options.method, 'POST')
    assert.equal(options.port, 443)
    const req = Object.assign(new EventEmitter(), {
      end: (data: Buffer) => {
        writes++
        assert.deepEqual(data, body)
        finish({ statusCode: status, destroy: () => {} })
      },
      destroy: (error: Error) => req.emit('error', error),
    })
    queueMicrotask(() => {
      const socket = Object.assign(new EventEmitter(), { authorized: trusted, remoteAddress: actual })
      req.emit('socket', socket)
      socket.emit('secureConnect')
    })
    return req
  }) as unknown as typeof request
  const send = createHookTransport(async (host) => {
    assert.equal(host, url.hostname)
    return [{ address: '8.8.8.8', family: 4 }]
  }, connect)
  const data = { url, headers, body, signal }
  assert.deepEqual(await send(data), { status: 204 })
  status = 302
  assert.deepEqual(await send(data), { status: 302 })
  assert.equal(opens, 2)
  for (actual of ['127.0.0.1', '10.1.1.1', '8.8.4.4']) await assert.rejects(send(data), /VALIDATION_ERROR/)
  actual = '8.8.8.8'
  trusted = false
  await assert.rejects(send(data), /VALIDATION_ERROR/)
  assert.equal(writes, 2)
  await assert.rejects(send({ ...data, body: Buffer.alloc(1024 * 1024 + 1) }), /PAYLOAD_TOO_LARGE/)
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(send({ ...data, signal: cancelled.signal }), /abort/i)
  const pending = new AbortController()
  const lookup = createHookTransport(() => new Promise(() => {}), connect)
  const sent = lookup({ ...data, signal: pending.signal })
  pending.abort()
  await assert.rejects(sent, /abort/i)
  assert.equal(opens, 6)
})

test('X2-03: GitLab signing tokens verify the provider-defined message id, timestamp and binary body', () => {
  const token = randomBytes(32)
  const secret = 'whsec_' + token.toString('base64')
  const at = 1700000000,
    body = Buffer.from('{"kind":"изменения"}')
  const mac = createHmac('sha256', token)
    .update('test.' + at + '.')
    .update(body)
    .digest('base64')
  const headers = {
    'webhook-signature': 'v1,obsolete v1,' + mac,
    'webhook-id': 'test',
    'webhook-timestamp': String(at),
  }
  validateSignature('GITLAB', secret, body, headers, at)
  assert.throws(() => validateSignature('GITLAB', secret, body, headers, at - 301), /UNAUTHENTICATED/)
  assert.throws(
    () => validateSignature('GITLAB', secret, body, { ...headers, 'webhook-id': 'changed' }, at),
    /UNAUTHENTICATED/,
  )
  assert.throws(
    () => validateSignature('GITLAB', secret, body, { 'x-gitlab-token': secret }, at),
    /UNAUTHENTICATED/,
  )
})
