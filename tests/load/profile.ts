import assert from 'node:assert/strict'

export const budgets = {
  card: 350,
  list: 350,
  board: 900,
  search: 900,
  edit: 600,
  report: 2000,
  sse: 3000,
} as const
export type Metric = keyof typeof budgets
export type RequestKind = Exclude<Metric, 'sse'>
export type Session = {
  tenant: string
  token: string
  csrf: string
  projects: Project[]
  sprint: string
  sprintSize: number
  edit: { id: string; version: number }
}
export type Project = { id: string; key: string; board: string; total: number; kind: string }
export const profiles = {
  smoke: { sessions: 8, warmup: 3, seconds: 15, csv: 30, small: true, pace: 380 },
  pilot: { sessions: 100, warmup: 15, seconds: 60, csv: 200, small: false, pace: 3200 },
  full: { sessions: 100, warmup: 300, seconds: 1800, csv: 10000, small: false, pace: 3200 },
} as const
export type Profile = keyof typeof profiles
export type Input = { origin: string; url: string; sessions: Session[]; profile: Profile }
export function distribution(size: 'small' | 'full') {
  // The first board is at the acceptance limit. Keep exactly one restricted
  // issue per ten records, including in the smaller projects.
  return size === 'small'
    ? [200, 100, 100, 100]
    : [5000, ...Array<number>(95).fill(960), ...Array<number>(4).fill(950)]
}
export function weightedDeck(random: () => number, cycle: number): RequestKind[] {
  const kinds: RequestKind[] = [
    'card',
    'card',
    'card',
    'card',
    'card',
    'card',
    'card',
    'card',
    'list',
    'board',
    'list',
    'board',
    cycle % 2 === 0 ? 'list' : 'board',
    'search',
    'search',
    'search',
    'search',
    'edit',
    'edit',
    'report',
  ]
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[kinds[i], kinds[j]] = [kinds[j]!, kinds[i]!]
  }
  return kinds
}
export function pseudoRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0
    return state / 4294967296
  }
}
export type Measurements = {
  latency: Record<Metric, number[]>
  errors: Record<string, number>
  writes: { id: string; version: number }[]
}
export function measurements(): Measurements {
  return {
    latency: { card: [], list: [], board: [], search: [], report: [], edit: [], sse: [] },
    errors: {},
    writes: [],
  }
}
export function percentile(values: number[], part: number) {
  if (!values.length) return null
  assert.ok(part > 0 && part <= 1)
  const sorted = values.toSorted((a, b) => a - b)
  return Math.ceil(sorted[Math.ceil(sorted.length * part) - 1]!)
}
export function summarize(data: Measurements, seconds: number) {
  const metrics = Object.entries(data.latency).map(([name, times]) => {
    const limit = budgets[name as Metric],
      p95 = percentile(times, 0.95)
    return {
      name,
      count: times.length,
      limit_ms: limit,
      p50_ms: percentile(times, 0.5),
      p95_ms: p95,
      p99_ms: percentile(times, 0.99),
      pass: p95 !== null && p95 <= limit,
    }
  })
  const success = metrics.reduce((n, m) => n + (m.name === 'sse' ? 0 : m.count), 0)
  const total = success + Object.values(data.errors).reduce((s, n) => s + n, 0)
  const failed = Object.entries(data.errors).reduce(
    (n, [code, v]) => n + (/:(5\d\d|timeout|transport)$/.test(code) ? v : 0),
    0,
  )
  const complete =
    success > 0 &&
    data.writes.length === data.latency.edit.length &&
    data.latency.sse.length === data.writes.length
  const valid = total === success + failed
  return {
    seconds,
    total,
    success,
    failed,
    errors: data.errors,
    rps: Math.floor((100 * success) / seconds) / 100,
    rate_ok: success / seconds >= 25,
    errors_ok: total > 0 && valid && failed / total < 0.005,
    confirmed: data.writes.length,
    sse_complete: complete,
    metrics,
  }
}
