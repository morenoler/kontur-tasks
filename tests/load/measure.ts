import { drive } from './transport.js'
import { setTimeout as wait } from 'node:timers/promises'
import type pg from 'pg'
import type { Db } from '../../packages/db/src/index.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import type { Run } from './driver.js'
import { profiles, summarize, type Input } from './profile.js'

async function confirmed(c: pg.Client, expected: Run['measured']['writes']) {
  const result = await c.query<{ n: number }>(
    `select count(*)::int n from
    jsonb_to_recordset($1::jsonb) as e(id uuid,version bigint)
    join issues i on i.id=e.id and i.version>=e.version
    join issue_changes h on h.tenant_id=i.tenant_id and h.issue_id=e.id and h.issue_version=e.version
    join outbox_events o on o.tenant_id=i.tenant_id and o.aggregate_type='issue' and o.aggregate_id=e.id and o.aggregate_version=e.version and o.event_seq=1
    where h.kind='issue.updated' and o.event_type=h.kind`,
    [JSON.stringify(expected)],
  )
  return result.rows[0]!.n
}
export async function measure(db: Db, c: pg.Client, input: Input, revision: string | null, alias?: string) {
  const controller = new AbortController()
  const profile = profiles[input.profile]
  const deadline = setTimeout(() => controller.abort(), (profile.warmup + profile.seconds + 90) * 1000)
  const delivery = (async () => {
    while (!controller.signal.aborted) {
      const done = await drainOnce(db, { signal: controller.signal })
      await wait(done ? 50 : 750)
    }
  })()
  void delivery.catch(() => controller.abort())
  let run: Awaited<ReturnType<typeof drive>>
  try {
    run = await drive(input, controller.signal, revision, alias)
  } finally {
    clearTimeout(deadline)
    controller.abort()
    await delivery
  }
  const expected = [...run.warm.writes, ...run.measured.writes]
  const saved = await confirmed(c, expected)
  const report = summarize(run.measured, profile.seconds)
  const warm = summarize(run.warm, profile.warmup)
  return {
    generator: run.generator,
    started_at: run.started_at,
    finished_at: run.finished_at,
    warm,
    report,
    streams: run.streams,
    confirmed_total: expected.length,
    verified_total: saved,
    loss: expected.length - saved,
    pass:
      saved === expected.length &&
      run.streams &&
      report.rate_ok &&
      report.errors_ok &&
      report.sse_complete &&
      report.metrics.every((v) => v.pass),
  }
}
