import { expect, test } from '@playwright/test'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import type {
  AlertSource,
  Incident,
  OpsProblem,
  OpsWorkspace,
} from '../../packages/contracts/src/ops-incidents.js'
import type { ChangeGate, OpsChange } from '../../packages/contracts/src/ops-changes.js'
import { origin, signIn } from './m1-api.js'
import { alerts, btn, capture, roster } from './m5-ops-helpers.js'

test('AC-Q2-06 S2-04 S2-05 S2-06: два обращения, один инцидент, проблема, Bug и фактические границы окна высокого риска', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(150000)
  const f = await roster(page, 'REC')
  const service = await f.create()
  const portal = await f.createPortal()
  const open = () => browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  const responder = await open()
  const approver = await open()
  try {
    const ivan = await signIn(responder, 'ivan@north.test')
    const owner = await signIn(approver, 'owner@north.test')
    const requests = '/portal/' + f.slug + '/requests'
    const ticket = async (actor: typeof ivan, summary: string) => {
      await f.call('/service/portals/' + portal.id + '/profiles', 'POST', { user_id: actor.me.user.id })
      return actor.call<PortalRequest>(requests, 'POST', {
        request_type_id: portal.services[0]!.id,
        form_revision_id: portal.services[0]!.form_revision_id,
        answers: { summary, description: 'Не удаётся оплатить заказ' },
        attachment_ids: [],
      })
    }
    const first = await ticket(f, 'Платёж завис')
    const second = await ticket(ivan, 'Заказ не прошёл')
    expect(first.id).not.toBe(second.id)
    const source = await f.call<AlertSource>('/ops/services/' + service.id + '/sources', 'POST', {
      name: 'Мониторинг платежей',
    })
    const event = await alerts(request, f.root, source, 'SEV1')('gateway')
    expect(event.incident_id).toBeTruthy()
    const path = '/ops/incidents/' + event.incident_id
    const incident = () => f.call<Incident>(path)
    const command = async (operation: string, body: unknown = {}) =>
      f.call<Incident>(
        path + '/' + operation,
        operation === 'review' ? 'PUT' : 'POST',
        body,
        (await incident()).version,
      )
    for (const row of [first, second]) await command('requests', { request_id: row.id })
    expect((await incident()).requests).toHaveLength(2)
    expect((await responder.request.get(ivan.root + requests + '/' + first.id)).status()).toBe(404)
    await page.bringToFront()
    const view = f.route + '?service=' + service.id
    await page.goto(view + '&tab=incidents&incident=' + event.incident_id)
    const accept = btn(page, 'Принять инцидент')
    await expect(accept).toBeEnabled()
    await accept.press('Enter')
    await expect(btn(page, 'Отметить восстановление')).toBeEnabled()
    expect((await incident()).state).toBe('ACKNOWLEDGED')
    await command('updates', {
      impact: 'Переводы приостановлены',
      next_update_at: new Date(Date.now() + 3600000).toISOString(),
      request_ids: [first.id, second.id],
      confirmed: true,
    })
    for (const [actor, t] of [
      [f, first],
      [ivan, second],
    ] as const) {
      const saved = await actor.call<PortalRequest>(requests + '/' + t.id)
      expect(saved.replies).toHaveLength(1)
      expect(saved.replies[0]?.body).toContain('Переводы приостановлены')
      expect(saved.replies[0]?.body).not.toContain('Недоступен шлюз оплаты')
    }
    const problem = await f.call<OpsProblem>('/ops/problems', 'POST', {
      service_id: service.id,
      summary: 'Потеря соединения',
      root_cause: 'Исчерпана очередь',
      workaround: 'Резервный шлюз',
      incident_ids: [event.incident_id],
    })
    expect(problem.incidents).toHaveLength(1)
    await command('recover')
    await command('review', {
      timeline: 'Переключение завершено',
      lessons: 'Проверять очередь',
      no_actions_reason: '',
    })
    const detail = await command('actions', {
      summary: 'Предупреждать о задержках',
      owner_id: f.ivan,
      due_date: '2031-03-18',
    })
    expect(detail.actions).toHaveLength(1)
    const bug = await f.call<IssueDetail>('/issues/' + detail.actions[0]!.issue.id)
    expect(bug.type.code).toBe('BUG')
    expect(bug.links.some((link) => link.issue.id === detail.issue.id)).toBe(true)
    const closed = await command('close')
    expect(closed.problems[0]?.id).toBe(problem.id)
    expect(closed.events.map((item) => item.kind)).toEqual(
      expect.arrayContaining(['ACK', 'UPDATE', 'REVIEW', 'ACTION']),
    )
    const ws = await f.call<OpsWorkspace>('/ops/services/' + service.id + '/workspace?include_closed=true')
    expect(ws.incidents.data).toHaveLength(1)
    expect(ws.problems.data).toHaveLength(1)
    expect(ws.problems.data[0]?.closed).toBe(false)

    const start = Date.now() + 10000
    const target = { environment: 'prod', artifact_ref: 'pay:3.1' }
    const proposal = await f.call<OpsChange>('/ops/changes', 'POST', {
      ...target,
      summary: 'Исправить ' + bug.key,
      service_id: service.id,
      risk: 'HIGH',
      approver_ids: [f.ivan, f.owner],
      start_at: new Date(start).toISOString(),
      end_at: new Date(start + 10000).toISOString(),
      verification_plan: 'Проверить контрольный платёж',
      rollback_plan: 'Вернуть предыдущий образ',
    })
    const change = '/ops/changes/' + proposal.id
    const gate = () => f.call<ChangeGate>(change + '/gate?' + new URLSearchParams(target))
    const vote = await ivan.call<OpsChange>(change + '/approve', 'POST', {}, proposal.version)
    expect(vote).toMatchObject({ approvals: 1, state: 'PENDING' })
    expect((await gate()).allowed).toBe(false)
    const confirmed = await owner.call<OpsChange>(change + '/approve', 'POST', {}, vote.version)
    expect(confirmed).toMatchObject({ approvals: 2, state: 'RESERVED' })
    expect(await gate()).toMatchObject({ allowed: false, reason: 'TOO_EARLY' })
    // Check the actual API clock on both sides of the same window. No deployment is started.
    const options = { timeout: 25000, intervals: [200, 500, 1000] }
    await expect
      .poll(gate, options)
      .toMatchObject({ allowed: true, reason: 'APPROVED', valid_until: confirmed.end_at })
    await expect.poll(gate, options).toMatchObject({ allowed: false, reason: 'EXPIRED' })
    await page.goto(view + '&tab=changes&change=' + proposal.id)
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Согласовано 2/2', { exact: true })).toBeVisible()
    await btn(dialog, 'Проверить допуск').press('Enter')
    await expect(dialog.getByText('Окно завершилось.', { exact: true })).toBeVisible()
    await expect(btn(dialog, 'Начать выполнение')).toBeDisabled()
    await capture(page, 'expired-release-window')
  } finally {
    await responder.close()
    await approver.close()
  }
})
