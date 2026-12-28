// Private Q2 peers. This container receives no DB or storage credentials,
// has no uplink, and never sends or persists email, files or prompts.
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createSecureContext, TLSSocket } from 'node:tls'
import { createServer as httpsServer } from 'node:https'
import { browserChat } from './browser-chat.js'

const tls = {
  key: Buffer.from(process.env.VERIFY_TLS_KEY, 'base64'),
  cert: readFileSync('/verify.crt'),
}
const access = process.env.VERIFY_CHAT_TOKEN
if (!access) throw new Error('Expected a test peer credential.')
const secureContext = createSecureContext(tls)
delete process.env.VERIFY_TLS_KEY
delete process.env.VERIFY_CHAT_TOKEN

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '0.0.0.0', () => resolve())
  })
}

// Q2-02 attaches exactly one synthetic 600 x 200 canvas. Accept only that
// fixture shape and only after a complete, length-prefixed INSTREAM request.
function scan(socket) {
  const command = Buffer.from('zINSTREAM\0')
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  let input = Buffer.alloc(0)
  let header = false
  const chunks = []
  let total = 0
  socket.setTimeout(12000, () => socket.destroy())
  socket.on('error', () => socket.destroy())
  socket.on('data', (bytes) => {
    input = Buffer.concat([input, bytes])
    if (!header) {
      if (input.length < command.length) return
      if (!input.subarray(0, command.length).equals(command)) return socket.destroy()
      input = input.subarray(command.length)
      header = true
    }
    while (input.length >= 4) {
      const n = input.readUInt32BE(0)
      if (total + n > 2 * 1024 * 1024 || chunks.length > 512) return socket.destroy()
      if (input.length < 4 + n) return
      if (!n) {
        const file = Buffer.concat(chunks)
        if (
          input.length !== 4 ||
          file.length < 24 ||
          !file.subarray(0, 8).equals(png) ||
          file.readUInt32BE(16) !== 600 ||
          file.readUInt32BE(20) !== 200
        )
          return socket.destroy()
        socket.end('stream: OK\0')
        return
      }
      chunks.push(input.subarray(4, 4 + n))
      input = input.subarray(4 + n)
      total += n
    }
  })
}

// A STARTTLS sink only. Discard lines in DATA mode without interpreting them
// as commands. No recipient or message body is logged.
function smtp(socket, secure = false) {
  socket.setTimeout(15000, () => socket.destroy())
  socket.on('error', () => socket.destroy())
  let data = false
  let buffer = ''
  function receive(bytes) {
    buffer += bytes.toString('latin1')
    if (buffer.length > 256 * 1024) return socket.destroy()
    for (let i; (i = buffer.indexOf('\r\n')) >= 0;) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 2)
      if (data) {
        if (line === '.') {
          data = false
          socket.write('250 accepted\r\n')
        }
      } else if (/^EHLO /i.test(line)) {
        socket.write(
          secure ? '250 fixtures.release.test\r\n' : '250-fixtures.release.test\r\n250 STARTTLS\r\n',
        )
      } else if (!secure && line === 'STARTTLS' && !buffer) {
        socket.removeListener('data', receive)
        socket.write('220 begin TLS\r\n')
        smtp(new TLSSocket(socket, { secureContext, isServer: true }), true)
        return
      } else if (line === 'QUIT') return socket.end('221 bye\r\n')
      else if (!secure) return socket.end('530 TLS required\r\n')
      else if (line === 'DATA') {
        data = true
        socket.write('354 send message\r\n')
      } else if (/^(?:MAIL FROM:|RCPT TO:|RSET|NOOP)/i.test(line)) socket.write('250 OK\r\n')
      else return socket.end('502 unsupported\r\n')
    }
  }
  socket.on('data', receive)
  if (!secure) socket.write('220 fixtures.release.test ready\r\n')
}

await listen(createServer(scan), 3310)
await listen(
  createServer((s) => smtp(s)),
  1025,
)
const chat = await browserChat()
await listen(
  httpsServer(tls, async (req, res) => {
    if (req.method === 'GET' && req.url === '/health') return res.end('ready')
    if (req.method !== 'POST' || req.url !== '/api/chat' || req.headers.authorization !== 'Bearer ' + access)
      return res.writeHead(403).end()
    try {
      const parts = []
      let length = 0
      for await (const part of req) {
        length += part.length
        if (length > 2 * 1024 * 1024) return res.writeHead(413).end()
        parts.push(part)
      }
      const reply = await fetch(chat.origin + '/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: Buffer.concat(parts),
        signal: AbortSignal.timeout(6000),
      })
      res.writeHead(reply.status, { 'content-type': 'application/json' }).end(await reply.text())
    } catch {
      res.writeHead(500).end()
    }
  }),
  9444,
)
