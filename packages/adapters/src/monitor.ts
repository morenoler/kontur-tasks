import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { Mailer } from './mail.js'
import { isLoopback } from './config.js'

const code = z.enum(['QUEUE_LAG', 'HTTP_5XX', 'BACKUP_FAILURES'])
type Alarm = z.infer<typeof code>
const notice = z.strictObject({
  id: z.uuid(),
  code,
  result: z.enum(['ALERT', 'RESOLVED']),
  time: z.iso.datetime(),
})
type Notice = z.infer<typeof notice>
const checkpoint = z.strictObject({
  version: z.literal(1),
  firing: z.strictObject({ QUEUE_LAG: z.boolean(), HTTP_5XX: z.boolean(), BACKUP_FAILURES: z.boolean() }),
  backups: z.int().nonnegative(),
  consecutive: z.int().min(0).max(2),
  pending: z.array(notice),
})
type Checkpoint = z.infer<typeof checkpoint>
type Reading = { at: number; counters: number[]; oldest: number; depth: number }
type Options = {
  directory: string
  metrics: () => Promise<string>
  mail?: { to: string; send: Mailer }
  write?: (line: string) => void
}

const title: Record<Alarm, string> = {
  QUEUE_LAG: 'Возраст очереди выше 120 секунд в течение 5 минут',
  HTTP_5XX: 'Доля ответов 5xx выше 2% при не менее 100 запросах за 5 минут',
  BACKUP_FAILURES: 'Две последовательные ошибки резервного копирования',
}
const guidance: Record<Alarm, string> = {
  QUEUE_LAG: 'Проверьте готовность worker, аренды, динамику очереди и отложенные отправки.',
  HTTP_5XX: 'Сопоставьте время с выкладкой, проверьте готовность БД и коды операций.',
  BACKUP_FAILURES: 'Сохраните последнюю исправную копию. Проверьте доступность хранилища и свободное место.',
}

export function monitorDirectory(env = process.env) {
  return env.MONITOR_DIR || join('.local', env.NODE_ENV === 'test' ? 'test-monitor' : 'monitor')
}

export async function recordBackupResult(verified: boolean, directory = monitorDirectory()) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  // Одна завершённая попытка — один байт. Имена архивов и адреса
  // хранилищ не нужны. Не пропускаем короткую серию между опросами.
  await appendFile(join(directory, 'backups'), verified ? 'S' : 'F', { mode: 0o600, flush: true })
}

export async function collectMetrics(origin: string, token: string) {
  const target = new URL(origin)
  if (
    target.origin !== origin ||
    (target.protocol !== 'https:' && !(target.protocol === 'http:' && isLoopback(target.hostname)))
  )
    throw new Error('Недопустимый адрес источника метрик')
  const response = await fetch(new URL('/metrics', target), {
    headers: { authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Источник метрик недоступен')
  }
  return response.text()
}

function parseMetrics(text: string, at: number): Reading {
  const values = new Map<string, number>()
  for (const line of text.split(/\r?\n/)) {
    const match =
      /^(kontur_queue_(?:depth|oldest_age_seconds)|kontur_http_requests_total\{status_class="([1-5])xx"\})\s+([^\s]+)$/.exec(
        line,
      )
    if (!match) continue
    const name = match[2] ?? match[1]!,
      value = Number(match[3])
    if (
      values.has(name) ||
      !Number.isFinite(value) ||
      value < 0 ||
      (name !== 'kontur_queue_oldest_age_seconds' && !Number.isSafeInteger(value))
    )
      throw new Error('Некорректное значение метрики')
    values.set(name, value)
  }
  if (values.size !== 7) throw new Error('Неполный ответ источника метрик')
  return {
    at,
    oldest: values.get('kontur_queue_oldest_age_seconds')!,
    depth: values.get('kontur_queue_depth')!,
    counters: ['1', '2', '3', '4', '5'].map((key) => values.get(key)!),
  }
}

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

const windowMs = 300000
export class ServiceMonitor {
  private overSince?: number
  private samples: Reading[] = []
  private readonly write: (line: string) => void
  private constructor(
    private readonly options: Options,
    private state: Checkpoint,
  ) {
    this.write = options.write ?? console.log
  }

  static async open(options: Options) {
    if (options.mail && !z.email().safeParse(options.mail.to).success)
      throw new Error('Проверьте MONITOR_EMAIL')
    const state: Checkpoint = {
      version: 1,
      firing: { QUEUE_LAG: false, HTTP_5XX: false, BACKUP_FAILURES: false },
      backups: 0,
      consecutive: 0,
      pending: [],
    }
    await mkdir(options.directory, { recursive: true, mode: 0o700 })
    try {
      const data = await readFile(join(options.directory, 'state.json'), 'utf8')
      return new ServiceMonitor(options, checkpoint.parse(JSON.parse(data)))
    } catch (error) {
      if (!missing(error)) throw new Error('Не удалось прочитать состояние мониторинга', { cause: error })
      return new ServiceMonitor(options, state)
    }
  }

  private async save(next: Checkpoint) {
    const dir = this.options.directory
    const temp = join(dir, 'state.tmp')
    await writeFile(temp, JSON.stringify(next), { mode: 0o600, flush: true })
    await rename(temp, join(dir, 'state.json'))
    this.state = next
  }

  private event(
    started: number,
    operation: 'monitor.metrics' | 'monitor.backups' | 'monitor.delivery' | 'monitor.alert',
    item?: Notice,
  ) {
    const trace_id = item?.id ?? randomUUID()
    const alert = operation === 'monitor.alert'
    this.write(
      JSON.stringify({
        time: alert ? item!.time : new Date().toISOString(),
        severity: alert && item!.result === 'RESOLVED' ? 'INFO' : 'ERROR',
        trace_id,
        correlation_id: trace_id,
        operation,
        duration_ms: Math.max(0, Math.round(performance.now() - started)),
        result: alert ? item!.result : 'ERROR',
        ...(item ? { code: item.code } : {}),
      }),
    )
  }

  private change(next: Checkpoint, at: number, alarm: Alarm, firing: boolean) {
    if (next.firing[alarm] === firing) return
    next.firing[alarm] = firing
    next.pending.push({
      id: randomUUID(),
      code: alarm,
      result: firing ? 'ALERT' : 'RESOLVED',
      time: new Date(at).toISOString(),
    })
  }

  private sample(next: Checkpoint, reading: Reading) {
    const { at, counters, oldest, depth } = reading
    const previous = this.samples.at(-1)
    if (previous && (at <= previous.at || at - previous.at > 60000)) {
      this.overSince = undefined
      this.samples = []
    }
    if (oldest > 120 && depth > 0) {
      this.overSince ??= at
      if (at - this.overSince >= windowMs) this.change(next, at, 'QUEUE_LAG', true)
    } else {
      this.overSince = undefined
      this.change(next, at, 'QUEUE_LAG', false)
    }
    // После перезапуска API счётчики могут уменьшиться. Старые приращения
    // не суммируем с новой серией и не снимаем тревогу на пустом окне.
    if (previous && counters.some((v, i) => v < previous.counters[i]!)) this.samples = []
    this.samples.push(reading)
    while (this.samples[1] && this.samples[1].at <= at - windowMs) this.samples.shift()
    const base = this.samples[0]!
    const total = counters.reduce((sum, v, i) => sum + v - base.counters[i]!, 0)
    const errors = counters[4]! - base.counters[4]!
    if (total >= 100 || at - base.at >= windowMs)
      this.change(next, at, 'HTTP_5XX', total >= 100 && errors * 100 > 2 * total)
  }

  private async backupEvents(next: Checkpoint, at: number) {
    let history: string
    try {
      history = await readFile(join(this.options.directory, 'backups'), 'ascii')
    } catch (error) {
      if (missing(error) && next.backups === 0) return
      throw error
    }
    if (history.length < next.backups || /[^FS]/.test(history))
      throw new Error('Нарушена история резервных копий')
    for (const result of history.slice(next.backups)) {
      next.consecutive = result === 'S' ? 0 : Math.min(2, next.consecutive + 1)
      next.backups++
      this.change(next, at, 'BACKUP_FAILURES', next.consecutive >= 2)
    }
  }

  private async deliver(started: number) {
    while (this.state.pending.length) {
      const current = this.state.pending[0]!
      const mail = this.options.mail
      if (mail) {
        const { code, result, id, time } = current
        const caption = result === 'ALERT' ? 'Тревога' : 'Тревога снята'
        try {
          await mail.send({
            id,
            to: mail.to,
            subject: caption + ' · ' + title[code],
            text: [
              caption + ' · ' + code,
              time,
              title[code],
              result === 'ALERT' ? guidance[code] : 'Проверьте итоговый замер и завершите разбор инцидента.',
            ].join('\n'),
          })
        } catch {
          this.event(started, 'monitor.delivery', current)
          return
        }
      }
      await this.save({ ...this.state, pending: this.state.pending.slice(1) })
    }
  }

  // Один экземпляр и последовательные вызовы. При потере источника
  // сохраняем действующие тревоги. Провал опроса не считается нулём.
  async poll(now = new Date()) {
    const at = now.valueOf(),
      started = performance.now()
    const next = structuredClone(this.state)
    try {
      this.sample(next, parseMetrics(await this.options.metrics(), at))
    } catch {
      this.overSince = undefined
      this.samples = []
      this.event(started, 'monitor.metrics')
    }
    try {
      await this.backupEvents(next, at)
    } catch {
      this.event(started, 'monitor.backups')
    }
    const notices = next.pending.slice(this.state.pending.length)
    if (notices.length || next.backups !== this.state.backups) await this.save(next)
    for (const item of notices) this.event(started, 'monitor.alert', item)
    await this.deliver(started)
  }
}
