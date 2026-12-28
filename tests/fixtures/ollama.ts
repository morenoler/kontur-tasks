import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export type ChatPacket = {
  model: string
  messages: [{ role: 'system'; content: string }, { role: 'user'; content: string }]
  stream: boolean
  think: boolean
  format: Record<string, unknown>
  options: { num_predict: number; temperature: number }
}
export type ChatReply = (packet: ChatPacket, response: ServerResponse) => Promise<unknown> | unknown

export function chatAnswer(payload: unknown, params: Record<string, unknown> = {}) {
  return {
    done: true,
    done_reason: 'stop',
    message: { role: 'assistant', content: JSON.stringify(payload), thinking: 'discard-private-data' },
    prompt_eval_count: 125,
    eval_count: 50,
    ...params,
  }
}

// The test peer cannot reach an external network. It accepts a single
// non-streaming endpoint on a random loopback port.
export async function localChat(reply: ChatReply) {
  const calls: { packet: ChatPacket; path: string; auth?: string }[] = []
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = []
      for await (const part of req) chunks.push(part)
      const packet = JSON.parse(Buffer.concat(chunks).toString('utf8')) as ChatPacket
      const path = req.method + ' ' + req.url
      calls.push({ packet, path, auth: req.headers.authorization })
      if (path !== 'POST /api/chat') {
        res.writeHead(404).end()
        return
      }
      const data = await reply(packet, res)
      if (!res.writableEnded && !res.destroyed) {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(data))
      }
    } catch {
      res.destroy()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const close = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  return { origin, close, calls }
}
