import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture, smoke } from '../fixtures/api.js'

function parse(message: string) {
  const [head, ...body] = message.split('\n\n')
  const [first, ...fields] = head!.split('\n')
  const headers: Record<string, string> = {}
  for (const line of fields) {
    const colon = line.indexOf(': ')
    assert.ok(colon > 0, 'Expected a header')
    const name = line.slice(0, colon).toLowerCase()
    assert.ok(!Object.hasOwn(headers, name), 'Repeated example header')
    headers[name] = line.slice(colon + 2)
  }
  return { first: first!, headers, body: body.join('\n\n') }
}

function session(cookie: string | undefined) {
  const value = /(?:^|;\s*)kontur_session=([^;]+)/.exec(cookie ?? '')?.[1]
  assert.ok(value, 'Missing session cookie')
  return value
}

// Never include a whole response (which can contain a session token) in assertion output.
function compare(actual: unknown, expected: unknown, field = 'response') {
  if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', field)
    for (const [key, value] of Object.entries(expected)) {
      assert.ok(Object.hasOwn(actual, key), field + '.' + key)
      compare((actual as Record<string, unknown>)[key], value, field + '.' + key)
    }
  } else {
    assert.ok(actual === expected, field)
  }
}

test('Q3-06 AC-Q2-01: published HTTP examples reproduce headers, replay, conflict and access checks', async (t) => {
  const doc = readFileSync('docs/api/examples.md', 'utf8').replaceAll('\r\n', '\n')
  const blocks = [...doc.matchAll(/^~~~http\n([\s\S]*?)\n~~~$/gm)].map((match) => match[1]!)
  assert.equal(blocks.length, 18)
  const f = await apiFixture(t)
  await seedIssues(f.db, f.config)
  const elena = await f.login('elena@north.test')
  const pavel = await f.login('pavel@south.test')
  const variables: Record<string, string> = {
    host: new URL(f.config.WEB_ORIGIN).host,
    origin: f.config.WEB_ORIGIN,
    password: f.password,
    north: smoke.north,
    south: smoke.south,
    ivan: smoke.ivan,
    anna: smoke.anna,
    shop: smokeProjects.north,
    bug: smokeProjects.bug,
    elena_session: session(elena.cookie),
    elena_csrf: elena.csrf,
    pavel_session: session(pavel.cookie),
  }
  const substitute = (block: string) =>
    block.replace(/\{\{([a-z_]+)\}\}/g, (_, name: string) => {
      const value = variables[name]
      assert.ok(value, 'Missing example value for ' + name)
      return value
    })
  const codes: number[] = []
  for (let i = 0; i < blocks.length; i += 2) {
    const request = parse(substitute(blocks[i]!))
    const [method, url, protocol] = request.first.split(' ')
    assert.equal(protocol, 'HTTP/1.1')
    assert.ok(method === 'POST' || method === 'GET' || method === 'PATCH')
    assert.ok(url?.startsWith('/api/v1/'))
    const send = () =>
      f.server.inject({
        url: url!,
        method,
        headers: request.headers,
        ...(request.body ? { payload: request.body } : {}),
      })
    const result = await send()
    codes.push(result.statusCode)
    const actual = result.json<Record<string, unknown>>()
    if (i === 0) {
      const cookie = result.headers['set-cookie']
      variables.session = session(Array.isArray(cookie) ? cookie[0] : cookie)
      assert.ok(typeof actual.csrf_token === 'string' && actual.csrf_token)
      variables.csrf = actual.csrf_token
    } else if (method === 'POST' && result.statusCode === 201) {
      assert.ok(typeof actual.id === 'string' && actual.id)
      variables.issue = actual.id
      const repeated = await send()
      assert.equal(repeated.statusCode, result.statusCode)
      compare(repeated.json(), { id: actual.id, key: actual.key, version: actual.version })
    }
    const response = parse(substitute(blocks[i + 1]!))
    assert.equal(result.statusCode, Number(response.first.split(' ')[1]), 'Example ' + (i / 2 + 1))
    for (const [name, value] of Object.entries(response.headers)) {
      assert.ok(result.headers[name] === value, 'Response header ' + name)
    }
    compare(actual, JSON.parse(response.body), 'Example ' + (i / 2 + 1))
    if (result.statusCode === 404) assert.ok(!result.body.includes('Чек приходит дважды'))
  }
  assert.deepEqual(codes, [200, 200, 201, 409, 200, 412, 200, 403, 404])
  pavel.tenant = smoke.south
  const own = await pavel.send('/issues/by-key/SHOP-42')
  assert.equal(own.statusCode, 200)
  assert.notEqual(own.json<{ id: string }>().id, variables.issue)
  const current = await elena.send('/issues/' + variables.issue)
  assert.equal(current.statusCode, 200)
  compare(current.json(), { assignee_id: smoke.ivan, version: 2 })
})
