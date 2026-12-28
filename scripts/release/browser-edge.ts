import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { get } from 'node:https'
import { createServer, type Socket } from 'node:net'
import { once } from 'node:events'
import type { Compose } from './compose.js'

// Compose keeps all services on an internal network with no published ports.
// Relay TLS bytes only to the fixed HTTPS endpoint inside this project's edge.
// Neither the database nor the bucket is exposed to the browser.
const bridge = `
const socket = require('node:net').connect(8443,'127.0.0.1')
socket.on('error',()=>process.exit(1))
process.stdin.on('end',()=>socket.destroy())
process.stdin.on('error',()=>socket.destroy())
process.stdout.on('error',()=>socket.destroy())
socket.on('close',()=>process.stdin.destroy())
process.stdin.pipe(socket).pipe(process.stdout)
`

export async function browserEdge() {
  let edge: string | undefined
  const clients = new Set<Socket>()
  const processes = new Set<Promise<void>>()
  const listener = createServer((client) => {
    if (!edge) {
      client.destroy()
      return
    }
    clients.add(client)
    const docker = spawn('docker', ['exec', '-i', edge, 'node', '-e', bridge], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const close = () => {
      client.destroy()
    }
    const finished = new Promise<void>((resolve) => {
      docker.once('close', () => {
        close()
        resolve()
      })
    })
    processes.add(finished)
    void finished.then(() => processes.delete(finished))
    docker.on('error', close)
    docker.stdin.on('error', close)
    docker.stdout.on('error', close)
    client.on('error', close)
    client.setTimeout(60000, close)
    client.on('close', () => {
      clients.delete(client)
      docker.stdin.end()
      const stop = setTimeout(() => docker.kill(), 4000)
      stop.unref()
      void finished.then(() => clearTimeout(stop))
    })
    client.pipe(docker.stdin)
    docker.stdout.pipe(client)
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
      if (!/^[a-f0-9]{64}$/.test(id) || edge) throw new Error('Expected a single isolated edge.')
      const ca = await readFile(certificate)
      edge = id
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
      edge = undefined
      const closed = new Promise<void>((resolve) => listener.close(() => resolve()))
      for (const c of clients) c.destroy()
      await Promise.all([closed, ...processes])
    },
  }
}
