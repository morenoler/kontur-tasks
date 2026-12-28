import type { TestEvent } from 'node:test/reporters'
import { z } from 'zod'

const count = z.number().int().nonnegative()
export const restoreMetrics = z.strictObject({
  snapshot_at: z.iso.datetime(),
  rpo_ms: count,
  rto_ms: count,
  objects: count.positive(),
  bytes: count.positive(),
  tables: count.positive(),
  repeated_external_attempts: z.literal(0),
})

export function recoveryObservation(message: string) {
  if (!message.startsWith('{')) return
  try {
    const parsed = restoreMetrics.safeParse(JSON.parse(message))
    if (parsed.success) return parsed.data
  } catch {
    // Other diagnostics are not part of the recovery report.
  }
}

export const recoveryResult = z.strictObject({
  success: z.literal(true),
  passed: count.min(3),
  metrics: restoreMetrics,
})

// Only allow the numeric snapshot diagnostics, never child output or connection settings.
export default async function* reporter(events: AsyncIterable<TestEvent>) {
  let passed = 0
  let failed = false
  let finished = false
  let files = false
  let journal = false
  const observations: z.infer<typeof restoreMetrics>[] = []
  for await (const event of events) {
    if (event.type === 'test:diagnostic') {
      const data = recoveryObservation(event.data.message)
      if (data) observations.push(data)
    } else if (event.type === 'test:interrupted' || event.type === 'test:fail') failed = true
    else if (event.type === 'test:pass') {
      const { name, skip, todo, details } = event.data
      if (skip || todo) failed = true
      else if (details.type === 'test') {
        passed++
        if (name.includes('AC-Q1-02')) files = true
        if (name.includes('W5-05')) journal = true
      }
    } else if (event.type === 'test:summary') {
      if (!event.data.success) failed = true
      if (!event.data.file) finished = true
    }
  }
  const success = !failed && finished && files && journal && passed >= 3 && observations.length === 1
  yield JSON.stringify(success ? { success, passed, metrics: observations[0] } : { success: false }) + '\n'
}
