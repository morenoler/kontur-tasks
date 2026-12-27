import { asMember } from '../../../packages/domain/src/context.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { beginSignals, eventCursor, readSignals } from '../../../packages/domain/src/signals.js'
import { requireSession, type Routes } from './http.js'

export function registerStream(routes: Routes) {
  const { db, config } = routes.services
  const secret = config.SESSION_SECRET
  routes.add('events.stream', async (input) => {
    const { req, reply, params } = input
    const { user_id, session_id } = requireSession(input)
    const subject = { user_id, tenant_id: params.tenant_id!, trace_id: req.id }
    const header = req.headers['last-event-id']
    const start = await asMember(db, subject, async (tx, ctx) => {
      if (ctx.role === 'customer') throw new Problem('FORBIDDEN')
      return {
        ctx,
        batch: await beginSignals(tx, ctx, secret, typeof header === 'string' ? header : undefined),
      }
    })
    // Release the database connection before writing the first byte.
    const raw = reply.raw
    let closed = false
    let timer: NodeJS.Timeout | undefined
    let position = start.batch.position
    let heartbeat = Date.now()
    reply.hijack()
    raw.once('close', () => {
      closed = true
      clearTimeout(timer)
    })
    for (const [name, value] of Object.entries(reply.getHeaders()))
      if (value !== undefined) raw.setHeader(name, value)
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    })
    const cursor = (at: typeof position) => 'id: ' + eventCursor(secret, start.ctx, at) + '\n'
    const format = (batch: typeof start.batch) =>
      batch.messages
        .map(({ position, signal }) => cursor(position) + 'data: ' + JSON.stringify(signal) + '\n\n')
        .join('')
    raw.write('retry: 2000\n' + cursor(position) + ': ready\n\n' + format(start.batch))

    function schedule(ms: number) {
      if (!closed)
        timer = setTimeout(() => {
          void poll()
        }, ms)
    }
    async function poll() {
      if (closed) return
      try {
        const batch = await asMember(db, subject, (tx, ctx) => {
          if (ctx.role === 'customer') throw new Problem('FORBIDDEN')
          return readSignals(tx, ctx, position, session_id)
        })
        if (closed) return
        position = batch.position
        let chunk = format(batch)
        if (Date.now() - heartbeat > 15000) {
          chunk += cursor(position) + ': keep-alive\n\n'
          heartbeat = Date.now()
        }
        const wait = batch.more ? 0 : 1500
        if (chunk && !raw.write(chunk)) raw.once('drain', () => schedule(wait))
        else schedule(wait)
      } catch (error) {
        if (closed) return
        if (error instanceof Problem && [401, 403, 404].includes(error.status))
          raw.write('data: {"type":"access_changed"}\n\n')
        raw.end()
      }
    }
    schedule(0)
    return { status: 200 }
  })
}
