import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { fork } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { send } from '../fixtures/service-sla.js'
import { readSignals } from '../../packages/domain/src/signals.js'
import { projectJournal } from '../../packages/domain/src/events.js'
import { smoke } from '../fixtures/api.js'
import { rosterFixture, shift, at } from '../fixtures/ops-services.js'
import { createIssue } from '../../packages/domain/src/issues.js'
import { saveOpsService } from '../../packages/domain/src/ops-services.js'
import { saveOnCallShift } from '../../packages/domain/src/ops-shifts.js'
import {
  incidentEscalations,
  startIncidentEscalation,
  stopIncidentEscalation,
  tickIncidentEscalations,
} from '../../packages/domain/src/ops-escalations.js'
import { updateFeatures } from '../../packages/domain/src/features.js'

// Только для проверок таймера. Сигналы, подтверждение и переходы по HTTP
// проходят отдельный сценарий с тем же механизмом вызовов.
async function fixture(t: TestContext, scheduled = true, start = at()) {
  const f = await rosterFixture(t)
  const service = await f.register('Биллинг')
  const clock = (seconds: number) => new Date(start.getTime() + seconds * 1000)
  if (scheduled)
    await f.run((tx, actor) => saveOnCallShift(tx, actor, service.id, shift(smoke.owner, 0, 1800)))
  const { id, issue_id } = await f.run(async (tx, actor) => {
    const issue = await createIssue(
      tx,
      actor,
      f.project_id,
      { type_id: f.service.types.find((v) => v.code === 'TASK')!.id, summary: 'Сбой авторизации платежей' },
      { id: randomUUID(), at: start },
    )
    return (
      await sql<{
        id: string
        issue_id: string
      }>`insert into public.incident_details(tenant_id,project_id,service_id,issue_id,severity,started_at,created_at)
  values(${f.tenant_id}::uuid,${f.project_id}::uuid,${service.id}::uuid,${issue.id}::uuid,'SEV1',${start},${start}) returning id,issue_id`.execute(
        tx,
      )
    ).rows[0]!
  })
  const create = (seconds = 0) => f.run((tx, actor) => startIncidentEscalation(tx, actor, id, clock(seconds)))
  const log = (user_id: string = smoke.ivan) =>
    f.run((tx, actor) => incidentEscalations(tx, actor, id), user_id)
  const notices = () =>
    f.run((tx) =>
      tx
        .selectFrom('notifications')
        .select(['id', 'user_id', 'kind', 'channel', 'created_at'])
        .where('issue_id', '=', issue_id)
        .orderBy('created_at')
        .execute(),
    )
  const ack = (seconds: number, stop = true) =>
    f.run(async (tx) => {
      await sql`update public.incident_details set acknowledged_at=${clock(seconds)},acknowledged_by=${smoke.ivan}::uuid where id=${id}::uuid`.execute(
        tx,
      )
      if (stop) await stopIncidentEscalation(tx, id, clock(seconds))
    })
  const tick = (seconds: number) => tickIncidentEscalations(f.db, clock(seconds))
  return { ...f, item: service, id, issue_id, create, log, notices, ack, tick }
}

test('S2-03 · подтверждение через шесть минут останавливает эскалацию после резервного, конкурирующие повторы не дублируют вызовы', async (t) => {
  const f = await fixture(t)
  await Promise.all([f.create(), f.create()])
  const plan = await f.log()
  assert.deepEqual(
    plan.data.map((r) => [r.step, r.result, r.recipient_id, r.scheduled_at]),
    [
      ['ON_CALL', 'SENT', smoke.owner, at(0).toISOString()],
      ['BACKUP', 'PENDING', smoke.ivan, at(300).toISOString()],
      ['OWNER', 'PENDING', smoke.anna, at(600).toISOString()],
    ],
  )
  assert.equal(await f.tick(299), 0)
  const counts = await Promise.all([f.tick(300), f.tick(300), f.tick(300)])
  assert.equal(
    counts.reduce((x, y) => x + y),
    1,
  )
  await f.ack(360)
  await f.create(600)
  assert.equal(await f.tick(600), 0)
  const final = (await f.log()).data
  assert.deepEqual(
    final.map((r) => [r.step, r.result, r.sent_at]),
    [
      ['ON_CALL', 'SENT', at(0).toISOString()],
      ['BACKUP', 'SENT', at(300).toISOString()],
      ['OWNER', 'CANCELLED', null],
    ],
  )
  const notices = await f.notices()
  assert.deepEqual(
    notices.map((n) => [n.user_id, n.kind, n.channel, n.created_at]),
    [
      [smoke.owner, 'INCIDENT', 'IN_APP', at(0)],
      [smoke.ivan, 'INCIDENT', 'IN_APP', at(300)],
    ],
  )
  await assert.rejects(
    f.run((tx) =>
      tx
        .updateTable('incident_escalations')
        .set({ result: 'PENDING', sent_at: null, processed_at: null, notification_id: null })
        .where('id', '=', final[0]!.id)
        .execute(),
    ),
    { code: '23514' },
  )
})

test('S2-03 · при отсутствии смены первым вызывается руководитель, действовавшая политика сохраняется после правок сервиса', async (t) => {
  const f = await fixture(t, false)
  await f.create()
  assert.equal((await f.notices())[0]!.user_id, smoke.anna)
  await f.run((tx, actor) =>
    saveOpsService(
      tx,
      actor,
      f.body('Платежи', {
        escalation: { backup_id: smoke.owner, backup_after_seconds: 1, owner_after_seconds: 2 },
      }),
      f.item.id,
      1,
    ),
  )
  await f.create(60)
  assert.equal((await f.notices()).length, 1)
  assert.equal(await f.tick(650), 2)
  assert.equal(await f.tick(700), 0)
  assert.deepEqual(
    (await f.log()).data.map((r) => [r.result, r.recipient_id]),
    [
      ['SENT', smoke.anna],
      ['SENT', smoke.ivan],
      ['SENT', smoke.anna],
    ],
  )
  const delayed = (await f.notices()).filter((v) => v.created_at.getTime() === at(650).getTime())
  assert.equal(delayed.length, 2)
})

test('S2-03 · проверка подтверждения в worker прерывает оставшиеся вызовы и при пропущенной явной отмене', async (t) => {
  const f = await fixture(t)
  await f.create()
  await f.ack(59, false)
  assert.equal(await f.tick(610), 0)
  assert.deepEqual(
    (await f.log()).data.map((r) => r.result),
    ['SENT', 'CANCELLED', 'CANCELLED'],
  )
  assert.equal((await f.notices()).length, 1)
  await assert.rejects(
    f.run((tx, actor) => incidentEscalations(tx, actor, randomUUID())),
    { code: 'NOT_FOUND' },
  )
})

test('S2-03 · отзыв прав перед доставкой блокирует резервного, отключение сервиса приостанавливает обход', async (t) => {
  const f = await fixture(t)
  await f.create()
  await f.permit([smoke.anna], 2)
  assert.equal(await f.tick(300), 1)
  const plan = await f.log()
  assert.deepEqual(
    plan.data.map((r) => r.result),
    ['SENT', 'BLOCKED', 'PENDING'],
  )
  assert.equal((await f.notices()).length, 1)
  await f.run((tx, actor) => updateFeatures(tx, actor, { profile: 'CORE' }, 1))
  assert.equal(await f.tick(650), 0)
  await assert.rejects(f.log(), { code: 'FEATURE_DISABLED' })
  await f.run((tx, actor) => updateFeatures(tx, actor, { profile: 'SCALE' }, 2))
  assert.equal(await f.tick(651), 1)
  assert.equal((await f.notices()).length, 2)
})

test('S2-03 · отзыв incident.respond убирает вызов из входящих, отметок прочтения и повторной выдачи SSE', async (t) => {
  const f = await fixture(t)
  await f.create()
  const log = await f.log()
  assert.deepEqual(await send(f.agent, '/ops/incidents/' + f.id + '/escalations'), log)
  const notice = (await f.notices())[0]!
  const path = '/notifications/' + notice.id
  const listed = async () =>
    (
      await send<{ data: { id: string; kind: string; incident?: unknown }[] }>(f.viewer, '/notifications')
    ).data
      .filter((row) => row.id === notice.id)
      .map((row) => [row.kind, row.incident])
  await f.run(async (tx) => {
    const event = await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_id', '=', notice.id)
      .where('event_type', '=', 'notification.created')
      .executeTakeFirstOrThrow()
    await projectJournal(tx, event)
  })
  const replay = (id: string) =>
    f.run(
      async (tx, actor) =>
        (await readSignals(tx, actor, { offset: '0', revision: actor.access_revision })).messages
          .map((item) => item.signal)
          .filter((item) => item.id === notice.id),
      id,
    )
  assert.deepEqual(await listed(), [
    ['INCIDENT', { project_key: f.service.key, service_id: f.item.id, incident_id: f.id }],
  ])
  assert.deepEqual(await replay(smoke.owner), [{ type: 'notification.created', id: notice.id, version: 1 }])
  assert.deepEqual(await replay(smoke.ivan), [])
  await send(f.viewer, path, { method: 'PATCH', version: 1, body: { read: true } })
  await f.permit([smoke.ivan, smoke.anna], 2)
  assert.deepEqual(await replay(smoke.owner), [])
  assert.deepEqual(await listed(), [])
  await send(f.viewer, path, { method: 'PATCH', version: 2, body: { read: false } }, 404)
})

test('S2-03 · отдельный процесс worker восстанавливает обе просроченные ступени и не повторяет их после остановки', async (t) => {
  const f = await fixture(t, false, new Date(Date.now() - 11 * 60_000))
  await f.create()
  assert.equal((await f.notices()).length, 1)
  const child = fork(fileURLToPath(new URL('../fixtures/sandbox-worker.ts', import.meta.url)), [], {
    execArgv: ['--import', 'tsx'],
    silent: true,
    env: {
      ...process.env,
      DATABASE_URL: f.config.DATABASE_URL,
      MAIL_MODE: 'file',
      SANDBOX_ENABLED: 'true',
      SMTP_USER: undefined,
      SMTP_PASSWORD: undefined,
      IDENTITY_REALMS: undefined,
      INTEGRATION_MASTER_KEY: undefined,
      INTEGRATION_ALLOWED_HOSTS: '',
      VAPID_PRIVATE_KEY: undefined,
      VAPID_PUBLIC_KEY: undefined,
    },
  })
  child.stdout!.resume()
  child.stderr!.resume()
  const exited = once(child, 'exit')
  const limit = setTimeout(() => child.kill(), 45_000)
  try {
    for (let attempt = 0; attempt < 350 && child.exitCode === null; attempt++) {
      if ((await f.notices()).length === 3) break
      await wait(100)
    }
    assert.deepEqual(
      (await f.log()).data.map((row) => row.result),
      ['SENT', 'SENT', 'SENT'],
    )
  } finally {
    if (child.connected) child.send('stop')
    const [code] = await exited
    clearTimeout(limit)
    assert.equal(code, 0)
  }
  assert.equal(await tickIncidentEscalations(f.db), 0)
  assert.equal((await f.notices()).length, 3)
})
