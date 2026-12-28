import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { clamScanner } from '../../packages/adapters/src/clamav.js'

test('Q1-03: scanner sends framed bytes and accepts only the explicit ClamD success response', async (t) => {
  const bytes = randomBytes(140001)
  const results = [
    'stream: OK\0',
    'stream: test FOUND\0',
    'stream: timeout ERROR\0',
    'stream: OK',
    '',
    'bad: OK\0',
  ]
  const received: Buffer[] = []
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0)
    socket.on('data', (part: Buffer) => {
      buf = Buffer.concat([buf, part])
      if (buf.length < 10) return
      assert.equal(buf.subarray(0, 10).toString(), 'zINSTREAM\0')
      let i = 10
      const chunks: Buffer[] = []
      while (i + 4 <= buf.length) {
        const n = buf.readUInt32BE(i)
        i += 4
        if (!n) {
          received.push(Buffer.concat(chunks))
          const reply = results.shift()!
          socket.write(reply.slice(0, 2))
          socket.end(reply.slice(2))
          return
        }
        if (i + n > buf.length) return
        chunks.push(buf.subarray(i, i + n))
        i += n
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
  })
  const info = server.address()
  assert.ok(info && typeof info !== 'string')
  const scan = clamScanner({ CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: info.port })
  assert.equal(await scan(bytes), 'CLEAN')
  assert.equal(await scan(bytes), 'INFECTED')
  for (let i = 0; i < 4; i++) await assert.rejects(scan(bytes))
  assert.equal(received.length, 6)
  for (const item of received) assert.deepEqual(item, bytes)
})
