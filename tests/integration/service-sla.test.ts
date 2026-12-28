import { test } from 'node:test'
import { once } from 'node:events'
import { fork } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { sql } from 'kysely'
import { randomUUID } from 'node:crypto'
import { patch, post } from '../fixtures/workflow.js'
import type { WorkflowDraft } from '../../packages/contracts/src/workflows.js'
import assert from 'node:assert/strict'
import { slaFixture, send, put, settings } from '../fixtures/service-sla.js'
import { smoke } from '../fixtures/api.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { installThrough } from '../fixtures/upgrade.js'
import { seedSmoke } from '../../packages/db/src/seed.js'
import { asMember } from '../../packages/domain/src/context.js'
import { createProject } from '../../packages/domain/src/projects.js'
import { serviceFixture } from '../fixtures/service.js'
import { replyPortalRequest } from '../../packages/domain/src/service-requests.js'
import { replyAsAgent } from '../../packages/domain/src/service-replies.js'
import {
  startServiceCycles,
  serviceAgentReplied,
  serviceStatusChanged,
  serviceSharedComment,
  serviceWorkflowChanged,
} from '../../packages/domain/src/service-sla.js'
import type { SlaSettings, SlaHistory, QueueList } from '../../packages/contracts/src/service-queues.js'
import { tickServiceSla } from '../../packages/domain/src/service-sla.js'

const friday = (time: string) => new Date('2026-03-06T' + time + 'Z')
const monday = (time: string) => new Date('2026-03-09T' + time + 'Z')
async function weekdays(f: Awaited<ReturnType<typeof slaFixture>>) {
  const { version, ...original } = await send<SlaSettings>(f.admin, f.sla)
  const input = {
    ...original,
    calendars: original.calendars.map((c) => ({
      ...c,
      week: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: '09:00', end: '17:00' })),
    })),
    policies: original.policies.map((p) => ({ ...p, target_seconds: 7200 })),
  }
  await send<SlaSettings>(f.admin, settings, put(input, version))
  return input
}

test('AC-S1-03: выходные, первый ответ человека, пауза, контроль точной границы и единичное нарушение после восстановления таймера', async (t) => {
  const f = await slaFixture(t)
  await weekdays(f)
  const start = friday('16:30')
  const ticket = await f.ticket(start)
  const history = () => f.history(ticket.id)
  t.mock.timers.enable({ apis: ['Date'], now: friday('16:40').getTime() })
  const at = (d: Date) => t.mock.timers.setTime(d.getTime())
  await f.comment(ticket.issue_id, 'INTERNAL')
  await f.comment(ticket.issue_id, 'SHARED', smoke.owner)
  assert.deepEqual(
    (await history()).map((c) => c.state),
    ['RUNNING', 'RUNNING'],
  )
  at(friday('16:45'))
  await f.comment(ticket.issue_id)
  const [response] = await history()
  assert.equal(response!.state, 'COMPLETED')
  assert.equal(response!.elapsed_seconds, 900)
  at(monday('09:30'))
  await f.status(ticket.issue_id, 'WAITING_CUSTOMER')
  const paused = (await history())[1]!
  assert.equal(paused.state, 'PAUSED')
  assert.equal(paused.elapsed_seconds, 3600)
  assert.equal(paused.due_at, null)
  at(monday('10:30'))
  await f.status(ticket.issue_id, 'IN_PROGRESS')
  const deadline = monday('11:30')
  at(deadline)
  const exact = (await history())[1]!
  assert.equal(exact.elapsed_seconds, 7200)
  assert.equal(exact.due_at, deadline.toISOString())
  assert.equal(exact.remaining_seconds, 0)
  assert.equal(exact.breached, false)
  assert.equal(await tickServiceSla(f.db), 0)
  at(monday('11:31'))
  const overdue = (await history())[1]!
  assert.equal(overdue.remaining_seconds, -60)
  assert.equal(overdue.breached, true)
  assert.equal((await f.events('sla.breached')).length, 0)
  const attempts = await Promise.all([tickServiceSla(f.db), tickServiceSla(f.db)])
  assert.equal(attempts[0] + attempts[1], 1)
  await f.status(ticket.issue_id, 'RESOLVED')
  const [first, closed] = await history()
  assert.deepEqual(first, response)
  assert.equal(closed!.state, 'COMPLETED')
  assert.equal(closed!.elapsed_seconds, 7260)
  assert.equal(closed!.remaining_seconds, -60)
  assert.equal(closed!.breached_at, monday('11:30:01').toISOString())
  assert.equal(closed!.finished_at, monday('11:31').toISOString())
  assert.equal(await tickServiceSla(f.db), 0)
  const breaches = await f.events('sla.breached')
  assert.equal(breaches.length, 1)
  assert.equal(breaches[0]?.aggregate_id, closed!.id)
})

test('S1-06: портал создаёт обе метрики, ответ заявителя, робот и заметка не останавливают часы, публичный ответ и переход завершают нужные циклы', async (t) => {
  const f = await serviceFixture(t)
  const ticket = await f.create()
  const request = await f.run(smoke.anna, (tx) =>
    tx.selectFrom('service_requests').selectAll().where('id', '=', ticket.id).executeTakeFirstOrThrow(),
  )
  const path = '/service/requests/' + ticket.id + '/sla'
  const history = async () => (await send<SlaHistory>(f.agent, path)).cycles
  await send(f.customer, path, undefined, 403)
  await send(f.second, path, undefined, 403)
  const before = await history()
  assert.deepEqual(
    before.map((c) => [c.metric, c.policy_version, c.target_seconds]),
    [
      ['FIRST_RESPONSE', 1, 14400],
      ['RESOLUTION', 1, 86400],
    ],
  )
  await f.run(smoke.anna, async (tx, ctx) => {
    await startServiceCycles(tx, ctx, ticket.id)
    await serviceAgentReplied(tx, { ...ctx, user_id: smoke.automation }, ticket.id)
    await serviceStatusChanged(tx, ctx, request.issue_id, 'same', 'same')
  })
  await f.run(smoke.ivan, async (tx, ctx) => {
    await sql`select set_config('app.rule_run_id',${randomUUID()},true)`.execute(tx)
    await serviceAgentReplied(tx, ctx, ticket.id)
  })
  await f.run(f.customer_id, (tx, ctx) =>
    replyPortalRequest(tx, ctx, f.portal.slug, ticket.id, { body: 'Ещё одно сообщение', attachment_ids: [] }),
  )
  const agentReply = (visibility: 'SHARED' | 'INTERNAL') =>
    f.run(smoke.ivan, (tx, ctx) =>
      replyAsAgent(tx, ctx, ticket.id, { body: 'Обращение принято', attachment_ids: [], visibility }),
    )
  await agentReply('INTERNAL')
  assert.deepEqual(
    (await history()).map((c) => c.state),
    ['RUNNING', 'RUNNING'],
  )
  await agentReply('SHARED')
  const first = (await history())[0]!
  assert.equal(first.state, 'COMPLETED')
  await agentReply('SHARED')
  assert.deepEqual((await history())[0], first)
  await f.done(request.issue_id)
  assert.deepEqual(
    (await history()).map((c) => c.state),
    ['COMPLETED', 'COMPLETED'],
  )
})

test('S1-06: новая цель действует с повторного открытия, текущий цикл сохраняет свой календарь, завершённые интервалы защищены', async (t) => {
  const f = await slaFixture(t)
  const start = friday('16:30')
  const ticket = await f.ticket(start, 'Исправить конфигурацию', 'HIGH')
  const first = await f.history(ticket.id, start)
  assert.deepEqual(
    first.map((c) => c.policy_version),
    [1, 1],
  )
  const config = await weekdays(f)
  const match = {
    ...config.policies[1]!,
    target_seconds: 3600,
    priority: 1,
    when: {
      priority_id: f.service.priorities.find((p) => p.code === 'HIGH')!.id,
      request_type_id: f.type.id,
      channel: 'PORTAL',
    },
  }
  const updated = { ...config, policies: [config.policies[0], { ...config.policies[1], priority: 2 }, match] }
  await send(f.admin, settings, put(updated, 2))
  t.mock.timers.enable({ apis: ['Date'], now: friday('16:45').getTime() })
  await f.comment(ticket.issue_id)
  await f.status(ticket.issue_id, 'WAITING_CUSTOMER')
  assert.equal((await f.history(ticket.id))[1]!.state, 'PAUSED')
  t.mock.timers.setTime(friday('16:50').getTime())
  await f.status(ticket.issue_id, 'RESOLVED')
  const frozen = (await f.history(ticket.id))[1]!
  assert.equal(frozen.policy_version, 1)
  assert.equal(frozen.target_seconds, 86400)
  assert.equal(frozen.elapsed_seconds, 900)
  assert.equal(frozen.breached, false)
  t.mock.timers.setTime(friday('16:55').getTime())
  await f.status(ticket.issue_id, 'OPEN')
  const reopened = await f.history(ticket.id)
  assert.equal(reopened.length, 3)
  assert.equal(reopened[1]!.policy_version, 3)
  assert.equal(reopened[1]!.target_seconds, 3600)
  assert.equal(reopened[1]!.cycle_no, 2)
  assert.equal(reopened[1]!.due_at, monday('09:55').toISOString())
  assert.deepEqual(reopened[2], frozen)
  t.mock.timers.setTime(monday('09:55').getTime())
  await f.status(ticket.issue_id, 'RESOLVED')
  const completed = (await f.history(ticket.id))[1]!
  assert.equal(completed.elapsed_seconds, 3600)
  assert.equal(completed.state, 'COMPLETED')
  assert.equal(completed.breached, false)
  assert.equal(await tickServiceSla(f.db, monday('12:00')), 0)
  await assert.rejects(
    f.act((tx) =>
      tx.updateTable('sla_cycles').set({ elapsed_seconds: 0 }).where('id', '=', completed.id).execute(),
    ),
    { code: '23514' },
  )
  await assert.rejects(
    f.act((tx) =>
      tx
        .updateTable('sla_intervals')
        .set({ ended_at: monday('12:00') })
        .where('cycle_id', '=', completed.id)
        .execute(),
    ),
    { code: '23514' },
  )
  await assert.rejects(
    f.act((tx) =>
      tx
        .insertInto('sla_intervals')
        .values({
          tenant_id: smoke.north,
          cycle_id: completed.id,
          started_at: monday('11:00'),
          ended_at: null,
        })
        .execute(),
    ),
    { code: '23514' },
  )
  assert.deepEqual((await f.history(ticket.id))[1], completed)
})

test('S1-07: окончание после простоя таймера само фиксирует нарушение и выдаёт одно событие на цикл', async (t) => {
  const f = await slaFixture(t)
  await weekdays(f)
  const ticket = await f.ticket(monday('09:00'))
  t.mock.timers.enable({ apis: ['Date'], now: monday('09:05').getTime() })
  await f.comment(ticket.issue_id)
  t.mock.timers.setTime(monday('11:01').getTime())
  await f.status(ticket.issue_id, 'RESOLVED')
  const [, resolution] = await f.history(ticket.id)
  assert.equal(resolution!.remaining_seconds, -60)
  assert.equal(resolution!.breached, true)
  assert.equal((await f.events('sla.breached')).length, 1)
  assert.equal((await f.events('sla.completed')).length, 2)
  assert.equal(await tickServiceSla(f.db), 0)
  assert.equal((await f.events('sla.breached')).length, 1)
})

test('S1-05 S1-06: удаление статуса при публикации схемы завершает приостановленный цикл и скрывает устаревшее условие от агента', async (t) => {
  const f = await slaFixture(t)
  const ticket = await f.ticket(new Date())
  await f.status(ticket.issue_id, 'WAITING_CUSTOMER')
  const waiting = await f.addition({ name: 'Ожидание клиента', jql: 'status = WAITING_CUSTOMER' })
  assert.equal(waiting.count, 1)
  const draft = await send<WorkflowDraft>(f.admin, '/schemes/' + f.service.scheme_id + '/drafts', post(), 201)
  const id = (code: string) => f.service.statuses.find((item) => item.code === code)!.id
  const path = '/drafts/' + draft.id
  const from_status_id = id('WAITING_CUSTOMER'),
    to_status_id = id('RESOLVED')
  const graph = {
    states: draft.graph.states.filter((item) => item.status_id !== from_status_id),
    transitions: draft.graph.transitions.filter(
      (item) => item.from_status_id !== from_status_id && item.to_status_id !== from_status_id,
    ),
  }
  const replacements = [{ from_status_id, to_status_id, resolution_id: f.service.resolutions[0]!.id }]
  await send(f.admin, path, patch({ graph, replacements }))
  await send(f.admin, path + '/publish', post({}, 2))
  const [, resolution] = await f.history(ticket.id)
  assert.equal(resolution!.state, 'COMPLETED')
  const list = await send<QueueList>(f.agent, f.list)
  const old = list.data.find((item) => item.id === waiting.id)!
  assert.equal(old.count, 0)
  assert.equal(old.jql, '')
  assert.equal(list.data.find((item) => item.is_default)!.count, 1)
})

test('S1-07: отдельный worker после двух запусков восстанавливает только новые нарушения из БД', async (t) => {
  const f = await slaFixture(t)
  const restart = async (expected: number) => {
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
        const breaches = await f.events('sla.breached')
        if (breaches.length === expected) return
        await wait(100)
      }
      assert.fail('Обработчик не восстановил пропущенные сроки обслуживания')
    } finally {
      if (child.connected) child.send('stop')
      const [code] = await exited
      clearTimeout(limit)
      assert.equal(code, 0)
    }
  }
  await f.ticket(new Date(Date.now() - 26 * 3600_000))
  assert.equal((await f.events('sla.breached')).length, 0)
  await restart(2)
  await f.ticket(new Date(Date.now() - 5 * 3600_000))
  await restart(3)
  const breaches = await f.events('sla.breached')
  assert.equal(new Set(breaches.map((item) => item.aggregate_id)).size, 3)
  assert.equal(breaches.length, 3)
})

test('S1-05: совместимость базы до схемы SLA и начальная очередь ранее созданного проекта после обновления', async (t) => {
  const f = await temporaryDatabase(false)
  t.after(f.close)
  await installThrough(f, '056_service.sql')
  await seedSmoke(f.db, f.config, randomUUID())
  const subject = { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() }
  const project = await asMember(f.db, subject, async (tx, actor) => {
    const created = await createProject(tx, actor, {
      name: 'Сервис существующего проекта',
      key: 'HELP',
      kind: 'SERVICE',
      template: 'SERVICE',
    })
    await serviceSharedComment(tx, actor, randomUUID())
    await serviceStatusChanged(tx, actor, randomUUID(), randomUUID(), randomUUID())
    await serviceWorkflowChanged(tx, actor, randomUUID())
    return created
  })
  assert.equal(await tickServiceSla(f.db), 0)
  await f.upgrade()
  await asMember(f.db, subject, async (tx, actor) => {
    const rows = await tx
      .selectFrom('service_queues')
      .selectAll()
      .where('project_id', '=', project.id)
      .execute()
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.is_default, true)
    await serviceStatusChanged(tx, actor, randomUUID(), randomUUID(), randomUUID())
    await serviceSharedComment(tx, actor, randomUUID())
  })
})
