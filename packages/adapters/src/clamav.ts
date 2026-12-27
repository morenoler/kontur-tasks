import { createConnection } from 'node:net'
import { Readable } from 'node:stream'
import type { Config } from './config.js'

export type FileScanner = (file: Buffer) => Promise<'CLEAN' | 'INFECTED'>

function* frames(file: Buffer) {
  yield Buffer.from('zINSTREAM\0')
  const step = 64 * 1024
  for (let offset = 0; offset < file.length; offset += step) {
    const chunk = file.subarray(offset, offset + step)
    const header = Buffer.alloc(4)
    header.writeUInt32BE(chunk.length)
    yield header
    yield chunk
  }
  yield Buffer.alloc(4)
}

// ClamD INSTREAM scans bytes over a private socket. A timeout, a limit, an
// incomplete response or an unknown signature format is never a clean result.
export function clamScanner({
  CLAMAV_HOST: host,
  CLAMAV_PORT: port,
}: Pick<Config, 'CLAMAV_HOST' | 'CLAMAV_PORT'>): FileScanner {
  return (file) =>
    new Promise((resolve, reject) => {
      const socket = createConnection({ host, port, signal: AbortSignal.timeout(16000) })
      const stream = Readable.from(frames(file), { objectMode: false })
      let response = ''
      function fail() {
        stream.destroy()
        socket.destroy()
        reject(new Error('Scan unavailable'))
      }
      socket.once('error', fail).once('close', fail)
      stream.once('error', fail)
      socket.once('connect', () => {
        stream.pipe(socket, { end: false })
      })
      socket.setEncoding('utf8')
      socket.on('data', (part) => {
        response += part
        if (response.length > 1024) return fail()
        if (!response.includes('\0')) return
        if (response === 'stream: OK\0') resolve('CLEAN')
        else if (/^stream: [^\0\r\n]+ FOUND\0$/.test(response)) resolve('INFECTED')
        else return fail()
        stream.destroy()
        socket.destroy()
      })
    })
}
