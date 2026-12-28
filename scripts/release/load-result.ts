import { z } from 'zod'
import { budgets, profiles } from '../../tests/load/profile.js'

const count = z.number().int().nonnegative()
const revision = z.string().regex(/^[0-9a-f]{40}$/)
const processInfo = {
  revision,
  dirty: z.literal(false),
  node: z.string(),
  platform: z.string(),
  ram_bytes: count.positive(),
}
const sample = z.strictObject({
  seconds: count.positive(),
  total: count,
  success: count,
  failed: count,
  errors: z.record(z.string(), count),
  rps: z.number().nonnegative(),
  rate_ok: z.boolean(),
  errors_ok: z.boolean(),
  confirmed: count,
  sse_complete: z.boolean(),
  metrics: z.array(
    z.strictObject({
      name: z.enum(budgetsKeys()),
      count,
      limit_ms: count.positive(),
      p50_ms: count.nullable(),
      p95_ms: count.nullable(),
      p99_ms: count.nullable(),
      pass: z.boolean(),
    }),
  ),
})
function budgetsKeys() {
  return Object.keys(budgets) as (keyof typeof budgets)[]
}

const fullReport = z.strictObject({
  profile: z.literal('full'),
  host: z.strictObject({
    ...processInfo,
    release: z.string(),
    arch: z.string(),
    cpu: z.string(),
    logical_cpus: count.positive(),
    image: z.string(),
    generator: z.string(),
    reference_hardware: z.literal(false).nullable(),
  }),
  generator: z.strictObject({ ...processInfo, cpus: count.positive() }),
  data: z.strictObject({
    tenants: z.literal(2),
    projects: z.literal(100),
    users: z.literal(1000),
    issues: z.literal(100000),
    hidden: z.literal(10000),
    comments: z.literal(500000),
    history: z.literal(1000000),
    events: z.literal(1000000),
    projected: z.literal(1000000),
    largest: z.literal(5000),
    sprint: z.literal(500),
    postgres: z.string(),
    db_bytes: count.positive(),
    index_bytes: count.positive(),
    issue_index_bytes: count.positive(),
    setup_seconds: count,
  }),
  preset: z.strictObject({
    sessions: z.literal(profiles.full.sessions),
    warmup: z.literal(profiles.full.warmup),
    seconds: z.literal(profiles.full.seconds),
    csv: z.literal(profiles.full.csv),
    small: z.literal(false),
    pace: count.positive(),
  }),
  started_at: z.iso.datetime(),
  finished_at: z.iso.datetime(),
  warm: sample,
  report: sample,
  streams: z.boolean(),
  confirmed_total: count,
  verified_total: count,
  loss: count,
  pass: z.boolean(),
  csv: z.strictObject({
    rows: count,
    preview_ms: count,
    ms: count,
    progress: z.boolean(),
    complete: z.boolean(),
    replay: z.boolean(),
    imported: count,
    pass: z.boolean(),
  }),
})

function requireMatch(ok: boolean) {
  if (!ok) throw new Error('Inconsistent measurements in the full load report.')
}

function checkSample(record: z.infer<typeof sample>, seconds: number) {
  const metrics = new Map(record.metrics.map((metric) => [metric.name, metric]))
  requireMatch(
    record.seconds === seconds &&
      metrics.size === record.metrics.length &&
      metrics.size === budgetsKeys().length,
  )
  for (const m of metrics.values()) {
    const quantiles = m.count
      ? m.p50_ms !== null &&
        m.p95_ms !== null &&
        m.p99_ms !== null &&
        m.p50_ms <= m.p95_ms &&
        m.p95_ms <= m.p99_ms
      : m.p50_ms === null && m.p95_ms === null && m.p99_ms === null
    requireMatch(
      quantiles && m.limit_ms === budgets[m.name] && m.pass === (m.p95_ms !== null && m.p95_ms <= m.limit_ms),
    )
  }
  let success = 0,
    errors = 0,
    failed = 0
  for (const m of metrics.values()) if (m.name !== 'sse') success += m.count
  for (const [code, value] of Object.entries(record.errors)) {
    errors += value
    if (/:(5\d\d|timeout|transport)$/.test(code)) failed += value
  }
  requireMatch(record.success === success && record.total === success + errors && record.failed === failed)
  requireMatch(
    record.rps === Math.floor((100 * success) / seconds) / 100 && record.rate_ok === success / seconds >= 25,
  )
  requireMatch(record.errors_ok === (record.total > 0 && failed === errors && failed / record.total < 0.005))
  requireMatch(
    record.sse_complete ===
      (success > 0 &&
        record.confirmed === metrics.get('edit')!.count &&
        record.confirmed === metrics.get('sse')!.count),
  )
}

// Keep numeric performance results independent of the operator's hardware acceptance.
export function summarizeLoad(input: unknown) {
  const data = fullReport.parse(input)
  const { host, report, preset, warm, csv, confirmed_total, verified_total, loss } = data
  requireMatch(host.revision === data.generator.revision && preset.pace === profiles.full.pace)
  const elapsed = Date.parse(data.finished_at) - Date.parse(data.started_at)
  requireMatch(elapsed >= preset.seconds * 1000 - 1000)
  checkSample(warm, preset.warmup)
  checkSample(report, preset.seconds)
  requireMatch(
    confirmed_total === report.confirmed + warm.confirmed && loss === confirmed_total - verified_total,
  )
  requireMatch(csv.rows === preset.csv && (!csv.replay || csv.imported === csv.rows))
  requireMatch(csv.pass === (csv.complete && csv.progress && csv.replay && csv.ms <= 300000))
  const passed =
    !loss &&
    data.streams &&
    report.rate_ok &&
    report.errors_ok &&
    report.sse_complete &&
    report.metrics.every((m) => m.pass) &&
    csv.pass
  requireMatch(data.pass === passed)
  return {
    revision: host.revision,
    started_at: data.started_at,
    finished_at: data.finished_at,
    platform: host.platform,
    generator: host.generator,
    reference_hardware: host.reference_hardware,
    numeric_targets_met: passed,
    seconds: report.seconds,
    rps: report.rps,
    requests: report.total,
    success: report.success,
    failed: report.failed,
    confirmed_total,
    verified_total,
    loss,
    p95_ms: Object.fromEntries(report.metrics.map((m) => [m.name, m.p95_ms])),
    csv,
  }
}
