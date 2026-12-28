// One stdio session for this disposable edge. Each HTTP/2 stream carries a
// single unmodified TLS connection to the local test API. No URL is forwarded.
import { performServerHandshake } from 'node:http2'
import { connect } from 'node:net'
import { Duplex } from 'node:stream'

const pipe = Duplex.from({ readable: process.stdin, writable: process.stdout })
const session = performServerHandshake(pipe, { settings: { maxConcurrentStreams: 64 } })
const close = () => session.destroy()
session.on('error', close)
pipe.on('error', close)
process.stdin.on('end', close)
process.stdin.on('error', close)
process.stdout.on('error', close)
session.on('stream', (stream, headers) => {
  stream.on('error', () => stream.destroy())
  if (headers[':method'] !== 'POST' || headers[':path'] !== '/edge') {
    stream.respond({ ':status': 404 })
    stream.end()
    return
  }
  const target = connect(8443, '127.0.0.1')
  target.on('error', () => stream.destroy())
  target.on('close', () => {
    if (!target.readableEnded) stream.destroy()
  })
  stream.on('close', () => target.destroy())
  target.once('connect', () => {
    if (stream.destroyed || stream.closed) return target.destroy()
    stream.respond({ ':status': 200 })
    stream.pipe(target).pipe(stream)
  })
})
