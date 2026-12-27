import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db } from '../../db/src/index.js'

type HttpSample = {
  operation: string
  durationMs: number
  status: number
  traceId: string
  correlationId: string
}

const serviceRoutes = new Map([
  ['GET /health/live', 'health.live'],
  ['GET /health/ready', 'health.ready'],
  ['GET /metrics', 'metrics'],
])

function operationCode(value: string) {
  // Only static operationId values and known infrastructure endpoints are safe to log.
  return /^[A-Za-z][A-Za-z0-9._-]{0,95}$/.test(value) ? value : (serviceRoutes.get(value) ?? 'http.other')
}

function identifier(value: string) {
  return /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(value) ? value : 'unavailable'
}

const requestBuckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30]
const importBuckets = [0.1, 1, 5, 10, 30, 60, 120, 300, 600, 1800, 3600]

class DurationHistogram {
  private sumMs = 0
  private count = 0
  private readonly counts: number[]

  constructor(private readonly bounds: number[]) {
    this.counts = bounds.map(() => 0)
  }

  observe(ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return
    this.sumMs += ms
    this.count++
    for (const [i, limit] of this.bounds.entries()) {
      if (ms <= limit * 1000) this.counts[i] = this.counts[i]! + 1
    }
  }

  samples(name: string) {
    return [
      `# TYPE ${name} histogram`,
      ...this.bounds.map((limit, i) => `${name}_bucket{le="${limit}"} ${this.counts[i]}`),
      `${name}_bucket{le="+Inf"} ${this.count}`,
      `${name}_sum ${this.sumMs / 1000}`,
      `${name}_count ${this.count}`,
    ]
  }
}

type QueueRow = {
  state: 'PENDING' | 'PROCESSING' | 'FAILED' | 'UNKNOWN'
  depth: number
  oldest: number
}

async function databaseGauges(db: Db) {
  // A row conflict can wait on a transaction ID whose pg_locks.database is NULL.
  const locks = await sql<{ waiting: number }>`
    SELECT count(*)::float8 AS waiting
    FROM pg_catalog.pg_locks l
    JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
    WHERE a.datname = current_database() AND NOT l.granted
  `.execute(db)
  const gauges = {
    kontur_db_locks_waiting: locks.rows[0]!.waiting,
    kontur_queue_depth: 0,
    kontur_queue_oldest_age_seconds: 0,
    kontur_queue_failed: 0,
    kontur_queue_unknown: 0,
  }
  // Serialize tenant transactions to avoid exhausting the application pool on a scrape.
  for (const tenantId of await listActiveTenantIds(db)) {
    const { rows } = await withTenant(db, tenantId, (tx) =>
      sql<QueueRow>`
      SELECT d.state, count(*)::float8 AS depth,
             greatest(0, extract(epoch FROM statement_timestamp() - min(e.occurred_at)))::float8 AS oldest
      FROM deliveries d
      JOIN outbox_events e ON e.tenant_id = d.tenant_id AND e.id = d.event_id
      WHERE d.tenant_id = ${tenantId}::uuid
        AND d.state IN ('PENDING','PROCESSING','FAILED','UNKNOWN')
      GROUP BY d.state
    `.execute(tx),
    )
    for (const row of rows) {
      if (row.state === 'FAILED') gauges.kontur_queue_failed += row.depth
      else if (row.state === 'UNKNOWN') gauges.kontur_queue_unknown += row.depth
      else {
        gauges.kontur_queue_depth += row.depth
        gauges.kontur_queue_oldest_age_seconds = Math.max(gauges.kontur_queue_oldest_age_seconds, row.oldest)
      }
    }
  }
  return gauges
}

export class Telemetry {
  private readonly requests = [0, 0, 0, 0, 0]
  private readonly latency = new DurationHistogram(requestBuckets)
  private readonly imports = new DurationHistogram(importBuckets)
  private accessDenied = 0
  private integrationErrors = 0

  constructor(private readonly write: (line: string) => void = (line) => console.log(line)) {}

  request(input: HttpSample): void {
    const { status, durationMs } = input
    const family = Math.floor(status / 100)
    if (!Number.isInteger(status) || family < 1 || family > 5) return
    const denied = status === 401 || status === 403
    this.requests[family - 1] = this.requests[family - 1]! + 1
    if (denied) this.accessDenied++
    this.latency.observe(durationMs)
    this.write(
      JSON.stringify({
        time: new Date().toISOString(),
        severity: family === 5 ? 'ERROR' : family === 4 ? 'WARN' : 'INFO',
        trace_id: identifier(input.traceId),
        correlation_id: identifier(input.correlationId),
        operation: operationCode(input.operation),
        duration_ms: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null,
        result: denied ? 'DENIED' : family >= 4 ? 'ERROR' : 'SUCCESS',
        status,
      }),
    )
  }

  importFinished(durationMs: number): void {
    this.imports.observe(durationMs)
  }

  integrationError(): void {
    this.integrationErrors++
  }

  /** Prometheus text format 0.0.4. All label values come from bounded, static sets. */
  async metrics(db: Db): Promise<string> {
    const gauges = await databaseGauges(db)
    return [
      '# TYPE kontur_http_requests_total counter',
      ...this.requests.map((count, i) => `kontur_http_requests_total{status_class="${i + 1}xx"} ${count}`),
      '# TYPE kontur_access_denied_total counter',
      `kontur_access_denied_total ${this.accessDenied}`,
      '# TYPE kontur_integration_errors_total counter',
      `kontur_integration_errors_total ${this.integrationErrors}`,
      ...this.latency.samples('kontur_http_request_duration_seconds'),
      ...this.imports.samples('kontur_import_duration_seconds'),
      ...Object.entries(gauges).flatMap(([name, count]) => [`# TYPE ${name} gauge`, `${name} ${count}`]),
      '',
    ].join('\n')
  }
}
