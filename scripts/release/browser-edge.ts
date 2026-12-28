import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { get } from 'node:https'
import { connect, constants } from 'node:http2'
import { createServer, type Socket } from 'node:net'
import { Duplex, type Readable, type Writable } from 'node:stream'
import { once } from 'node:events'
import type { Compose } from './compose.js'

// Use a single private stdio channel for concurrent TLS connections. Only the
// fixed test API is reachable. TLS handshakes and HTTP bytes stay end to end.
export function browserStreams(readable: Readable, writable: Writable) {
  const pipe = Duplex.from({ readable, writable })
  const session = connect('http://127.0.0.1', {
    createConnection: () => pipe,
    settings: { enablePush: false },
  })
  const stop = () => session.destroy()
  for (const stream of [readable, writable, pipe, session]) stream.on('error', stop)
  readable.on('end', stop)
  return {
    attach(client: Socket) {
      if (session.closed || session.destroyed) return client.destroy()
      const stream = session.request({ ':method': 'POST', ':path': '/edge' }, { endStream: false })
      const close = () => client.destroy()
      stream.on('response', (headers) => {
        if (headers[':status'] !== 200) return close()
        client.pipe(stream).pipe(client)
      })
      stream.on('error', close)
      stream.on('close', () => {
        if (!stream.readableEnded) close()
      })
      client.on('error', close)
      client.setTimeout(60000, close)
      client.on('close', () => stream.close(constants.NGHTTP2_CANCEL))
    },
    stop,
  }
}

function startRelay(id: string) {
  const docker = spawn('docker', ['exec', '-i', id, 'node', '/journey-bridge.mjs'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const relay = browserStreams(docker.stdout, docker.stdin)
  // Wait for the process itself. Its streams may already be detached when
  // the HTTP/2 session closes, so ChildProcess.close is not a reliable gate.
  const finished = new Promise<void>((resolve) => {
    const done = () => {
      relay.stop()
      resolve()
    }
    docker.once('error', done)
    docker.once('exit', done)
  })
  return {
    attach: relay.attach,
    async close() {
      relay.stop()
      docker.stdin.end()
      const stop = setTimeout(() => docker.kill(), 4000)
      try {
        await finished
      } finally {
        clearTimeout(stop)
      }
    },
  }
}

export async function browserEdge() {
  let relay: ReturnType<typeof startRelay> | undefined
  const clients = new Set<Socket>()
  const listener = createServer((client) => {
    if (!relay) {
      client.destroy()
      return
    }
    clients.add(client)
    client.on('close', () => clients.delete(client))
    relay.attach(client)
  })
  listener.maxConnections = 64
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const local = listener.address()
  if (!local || typeof local === 'string') {
    listener.close()
    throw new Error('Missing local browser port.')
  }
  const origin = 'https://127.0.0.1:' + local.port
  return {
    origin,
    async connect(compose: Compose, certificate: string) {
      const id = compose(['ps', '--quiet', 'edge']).trim()
      if (!/^[a-f0-9]{64}$/.test(id) || relay) throw new Error('Expected a single isolated edge.')
      const ca = await readFile(certificate)
      relay = startRelay(id)
      await new Promise<void>((resolve, reject) => {
        const request = get(
          origin + '/health/ready',
          { agent: false, ca, signal: AbortSignal.timeout(15000) },
          (res) => {
            res.resume()
            if (res.statusCode !== 200) reject(new Error('The isolated API is not ready.'))
            else resolve()
          },
        )
        request.on('error', reject)
      })
    },
    async close() {
      const current = relay
      relay = undefined
      const closed = new Promise<void>((resolve) => listener.close(() => resolve()))
      for (const c of clients) c.destroy()
      let timeout: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          Promise.all([closed, current?.close()]),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Timeout closing browser relay.')), 8000)
          }),
        ])
      } finally {
        clearTimeout(timeout)
      }
    },
  }
}
