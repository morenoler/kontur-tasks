import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { Telemetry } from '../../packages/adapters/src/observability.js'

test('Q1-05: each response emits a structured record with request context and result', () => {
  const lines: string[] = []
  const telemetry = new Telemetry((line) => lines.push(line))
  const traceId = randomUUID()
  const correlationId = randomUUID()
  for (const [status, severity, result] of [
    [201, 'INFO', 'SUCCESS'],
    [403, 'WARN', 'DENIED'],
    [503, 'ERROR', 'ERROR'],
  ] as const) {
    telemetry.request({ operation: 'issue.create', status, traceId, correlationId, durationMs: 42.625 })
    const record = JSON.parse(lines.at(-1)!)
    assert.equal(new Date(record.time).toISOString(), record.time)
    assert.deepEqual(record, {
      time: record.time,
      severity,
      trace_id: traceId,
      correlation_id: correlationId,
      operation: 'issue.create',
      result,
      status,
      duration_ms: 42.625,
    })
  }
  assert.equal(lines.length, 3)
})

test('Q1-05: URLs, request data, spoofed identifiers and accidental extra fields stay out of logs', () => {
  const lines: string[] = []
  const telemetry = new Telemetry((line) => lines.push(line))
  const request = {
    operation: 'GET /issues?query=very-secret&email=visitor@example.test',
    status: 401,
    traceId: 'Bearer very-secret',
    correlationId: 'visitor@example.test',
    durationMs: 2,
    headers: { authorization: 'very-secret' },
    body: { summary: 'confidential' },
  }
  telemetry.request(request)
  assert.doesNotMatch(lines.join(''), /@|very-secret|confidential|Bearer|issues/)
  assert.equal(JSON.parse(lines[0]!).operation, 'http.other')
  telemetry.request({ ...request, operation: 'GET /health/ready' })
  assert.equal(JSON.parse(lines[1]!).operation, 'health.ready')
})
