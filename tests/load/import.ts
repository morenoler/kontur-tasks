import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import type { Job } from '../../packages/contracts/src/jobs.js'
import type { Db } from '../../packages/db/src/index.js'
import { smoke } from '../../packages/db/src/seed.js'
import { createSession } from '../../packages/domain/src/session.js'
import { check, request, type Target } from './client.js'

export async function importCheck(
  target: Target,
  db: Db,
  c: pg.Client,
  secret: string,
  csv: { project_id: string; type_id: string },
  rows: number,
) {
  const { token, csrf_token: csrf } = await db
    .transaction()
    .execute((tx) => createSession(tx, smoke.anna, secret))
  const actor = { tenant: smoke.north, token, csrf }
  await request(target, actor, '/organization/grants', {
    method: 'PUT',
    version: 1,
    body: {
      grants: [{ action: 'bulk.use', effect: 'ALLOW', subject: { user_id: smoke.anna } }],
    },
  })
  const title = 'Загрузка '
  const body = {
    project_id: csv.project_id,
    default_type_id: csv.type_id,
    mode: 'CREATE',
    delimiter: ';',
    mapping: { summary: 'Название' },
    csv: 'Название\n' + Array.from({ length: rows }, (_, i) => title + (i + 1)).join('\n'),
  }
  const start = performance.now()
  const plan = await request<BatchPage>(target, actor, '/imports/preview', {
    method: 'POST',
    body,
    timeout: 300000,
  })
  check(plan.pending === rows && plan.total === rows)
  const preview_ms = Math.ceil(performance.now() - start)
  console.log('CSV · предпросмотр', rows, 'строк за', preview_ms, 'мс')
  const execute = () =>
    request<{ job_id: string }>(target, actor, '/batches/' + plan.id + '/execute', {
      method: 'POST',
      body: { confirm: true },
      version: plan.version,
      key,
      expected: 202,
    })
  const key = randomUUID()
  const { job_id } = await execute()
  const status = () => request<Job>(target, actor, '/jobs/' + job_id)
  let job = await status(),
    progress = false,
    lastCheck = 0
  const worker = performance.now()
  while (job.state === 'QUEUED' || job.state === 'RUNNING') {
    if (performance.now() - start > 305000) break
    const advanced = await runJobBatch(db, { steps: 20 })
    const now = performance.now()
    if (advanced === 0 || now - lastCheck > 1400 || !progress) {
      const next = await status()
      check(next.progress >= job.progress)
      if (next.progress > 0 && next.progress < 100) progress = true
      if (Math.floor(next.progress / 10) !== Math.floor(job.progress / 10))
        console.log('CSV ·', next.progress + '%', Math.round((now - worker) / 1000), 'с')
      job = next
      lastCheck = now
      if (!advanced) break
    }
  }
  const ms = Math.ceil(performance.now() - start)
  // Replay the same confirmation after completion as if the original response was lost.
  const duplicate = await execute()
  const report = await request<BatchPage>(target, actor, '/batches/' + plan.id)
  const verified = await c.query<{ n: number; unique_count: number }>(
    `select count(*)::int n,count(distinct summary)::int unique_count
    from issues where project_id=$1 and summary like $2`,
    [csv.project_id, title + '%'],
  )
  const actual = verified.rows[0]!
  const complete =
    job.state === 'SUCCEEDED' && job.progress === 100 && job.error_count === 0 && report.succeeded === rows
  const replay = duplicate.job_id === job_id && actual.n === rows && actual.unique_count === rows
  return {
    rows,
    preview_ms,
    ms,
    progress,
    complete,
    replay,
    imported: actual.n,
    pass: complete && progress && replay && ms <= 300000,
  }
}
