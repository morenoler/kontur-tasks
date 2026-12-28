import { setTimeout as wait } from 'node:timers/promises'
import { check, endpoint, exercise, RequestFailure } from './client.js'
import {
  measurements,
  profiles,
  pseudoRandom,
  weightedDeck,
  type Input,
  type Measurements,
  type Session,
} from './profile.js'

// The browser tab receiving notifications has a dedicated HTTP connection.
// Use the request start as a conservative upper bound on commit-to-SSE time.
// Include late arrivals after the measurement window, never skip missing events.
async function subscriber(input: Input, user: Session, signal: AbortSignal, arrivals: Map<string, number>) {
  const res = await fetch(endpoint(input, user, '/events'), {
    headers: { Cookie: 'kontur_session=' + user.token, Origin: input.origin, Accept: 'text/event-stream' },
    signal,
    redirect: 'error',
  })
  const stream = res.body
  check(res.ok && res.headers.get('Content-Type')?.startsWith('text/event-stream') && stream)
  return {
    done: (async () => {
      const reader = stream.getReader(),
        decoder = new TextDecoder()
      let buffer = ''
      try {
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const parts = buffer.split('\n')
          buffer = parts.pop()!
          for (const line of parts) {
            if (!line.startsWith('data: ')) continue
            const event = JSON.parse(line.slice(6)) as { type: string; id?: string; version?: number }
            if (event.type !== 'issue.updated') continue
            const key = event.id + ':' + event.version
            if (!arrivals.has(key)) arrivals.set(key, performance.now())
          }
        }
        return signal.aborted
      } catch {
        return signal.aborted
      } finally {
        reader.releaseLock()
      }
    })(),
  }
}

async function phase(input: Input, warm: boolean, arrivals: Map<string, number>) {
  const config = profiles[input.profile]
  const seconds = warm ? config.warmup : config.seconds
  const result = measurements()
  const sent = new Map<string, number>()
  const started = performance.now(),
    end = started + seconds * 1000
  let sentCount = 0
  const progress = setInterval(
    () =>
      console.error(
        warm ? 'Прогрев' : 'Замер',
        Math.round((performance.now() - started) / 1000),
        'с · запросов',
        sentCount,
        '· ошибки',
        JSON.stringify(result.errors),
      ),
    30000,
  )
  try {
    await Promise.all(
      input.sessions.map(async (user, index) => {
        const random = pseudoRandom((warm ? 337 : 1511) + 104729 * index)
        let next = started + random() * config.pace
        let cycle = index
        while (next < end) {
          for (const kind of weightedDeck(random, cycle++)) {
            if (next >= end) return
            await wait(Math.max(0, next - performance.now()))
            const start = performance.now()
            if (start >= end) return
            sentCount++
            try {
              await exercise(input, user, kind, random)
              result.latency[kind].push(performance.now() - start)
              if (kind === 'edit') {
                sent.set(user.edit.id + ':' + user.edit.version, start)
                result.writes.push({ ...user.edit })
              }
            } catch (e) {
              const key = kind + ':' + (e instanceof RequestFailure ? e.reason : 'invalid')
              result.errors[key] = (result.errors[key] ?? 0) + 1
            }
            // Random 60–140% of the interval, at most one request in flight per user.
            // A slow answer cannot build up requests or cause a catch-up burst.
            next = Math.max(performance.now() + 100, start + (0.6 + random() * 0.8) * config.pace)
          }
        }
      }),
    )
    await wait(Math.max(0, end - performance.now()))
  } finally {
    clearInterval(progress)
  }
  const fill = () => {
    for (const [id, from] of sent) {
      const received = arrivals.get(id)
      if (received !== undefined) {
        result.latency.sse.push(received - from)
        sent.delete(id)
      }
    }
  }
  return { result, fill, missing: () => sent.size }
}

export type Run = {
  warm: Measurements
  measured: Measurements
  streams: boolean
  started_at: string
  finished_at: string
}
export async function run(input: Input): Promise<Run> {
  const ctrl = new AbortController(),
    arrivals = new Map<string, number>()
  const observers = [...new Map(input.sessions.map((user) => [user.tenant, user])).values()]
  check(observers.length === 2)
  try {
    const streams = await Promise.all(observers.map((user) => subscriber(input, user, ctrl.signal, arrivals)))
    console.error('Прогрев ·', input.sessions.length, 'сессий')
    const warm = await phase(input, true, arrivals)
    const started_at = new Date().toISOString()
    console.error('Начало замера ·', started_at)
    const measured = await phase(input, false, arrivals)
    const finished_at = new Date().toISOString()
    const cutoff = performance.now() + 10000
    for (;;) {
      warm.fill()
      measured.fill()
      if (!(warm.missing() + measured.missing()) || performance.now() > cutoff) break
      await wait(100)
    }
    ctrl.abort()
    return {
      warm: warm.result,
      measured: measured.result,
      started_at,
      finished_at,
      streams: (await Promise.all(streams.map((s) => s.done))).every(Boolean),
    }
  } finally {
    ctrl.abort()
  }
}
