import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { connect, createServer } from 'node:net'
import { performServerHandshake } from 'node:http2'
import { PassThrough, Duplex } from 'node:stream'
import { browserEdge, browserStreams } from '../../scripts/release/browser-edge.js'
import { validateFixture } from '../../scripts/release/journey-fixtures.js'
import { packagedSession } from '../../scripts/release/packaged-session.js'

test('Q3-06: test credentials and database preparation stay on a disposable HTTPS origin', () => {
  const fixture = { origin: 'https://127.0.0.1:31211', shop: true, service: false, password: 'f'.repeat(64) }
  validateFixture(fixture)
  for (const origin of [
    'http://127.0.0.1:1234',
    'https://example.org:8888',
    'https://127.0.0.1:443',
    'https://127.0.0.1:99999',
    'https://127.0.0.1:2300/path',
    'https://127.0.0.1:2300\nKEY=value',
    'https://user@127.0.0.1:2300',
    'https://127.0.0.1:2300@other.test',
    'https://0.0.0.0:2300',
  ])
    assert.throws(() => validateFixture({ ...fixture, origin }))
  for (const password of ['', 'short-value', 'a'.repeat(62) + '\n=', 'a'.repeat(65)])
    assert.throws(() => validateFixture({ ...fixture, password }))
})

test('Q3-06: the browser endpoint refuses a missing or ambiguous Compose session before connecting', async (t) => {
  const edge = await browserEdge()
  t.after(() => edge.close())
  assert.match(edge.origin, /^https:\/\/127\.0\.0\.1:\d+$/)
  for (const name of ['', 'edge', 'a'.repeat(12), '9'.repeat(64) + '\n' + 'b'.repeat(64)]) {
    await assert.rejects(
      edge.connect((argv) => {
        assert.deepEqual(argv, ['ps', '--quiet', 'edge'])
        return name
      }, 'unused'),
      /single isolated edge/,
    )
  }
  const client = connect(Number(new URL(edge.origin).port), '127.0.0.1')
  await once(client, 'close', { signal: AbortSignal.timeout(4000) })
  assert.ok(client.destroyed)
  await assert.rejects(packagedSession('a'.repeat(40), [], { milestone: 'M1' }, 'chromium'), /Q2/)
  await assert.rejects(
    packagedSession('a'.repeat(40), [], { milestone: 'M1', story: 'AC-Q2-01', grep: '.*' }, 'chromium'),
    /Q2/,
  )
})

test(
  'Q3-06: one private edge session keeps simultaneous TLS streams separate across client cancellation',
  { timeout: 10000 },
  async (t) => {
    const requests = new PassThrough()
    const replies = new PassThrough()
    const peer = performServerHandshake(Duplex.from({ readable: requests, writable: replies }))
    const channels = browserStreams(replies, requests)
    const listener = createServer((client) => {
      channels.attach(client)
    })
    const seen: string[] = []
    peer.on('stream', (stream, headers) => {
      stream.on('error', () => stream.destroy())
      seen.push(headers[':method'] + ' ' + headers[':path'])
      if (seen.length === 1) {
        stream.respond({ ':status': 404 })
        stream.end()
        return
      }
      stream.respond({ ':status': 200 })
      stream.pipe(stream)
    })
    t.after(() => {
      listener.close()
      channels.stop()
      peer.destroy()
    })
    listener.listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const address = listener.address()
    assert.ok(address && typeof address !== 'string')
    const open = () => connect(address.port, '127.0.0.1')
    const rejected = open()
    await once(rejected, 'close')
    const round = async (value: number, abort = false) => {
      const client = open()
      const expected = Buffer.alloc(130000 + value * 4000, value)
      const parts: Buffer[] = []
      let size = 0
      client.on('data', (bytes: Buffer) => {
        if (abort) {
          client.destroy()
          return
        }
        parts.push(bytes)
        size += bytes.length
        if (size >= expected.length) client.destroy()
      })
      client.write(expected)
      await once(client, 'close')
      if (!abort) assert.ok(Buffer.concat(parts).equals(expected))
    }
    await Promise.all([round(1), round(2, true), round(3), round(4), round(5)])
    await round(6)
    assert.deepEqual(seen, Array<string>(7).fill('POST /edge'))
    channels.stop()
    await once(open(), 'close')
  },
)
