import { test, expect, type APIRequestContext } from '@playwright/test'
import type {
  AlertInput,
  AlertResult,
  AlertSource,
  Incident,
  OpsWorkspace,
} from '../../packages/contracts/src/ops-incidents.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import { signWebhook } from '../../packages/adapters/src/integration-security.js'
import { btn, roster, capture } from './m5-ops-helpers.js'

function alerts(
  request: APIRequestContext,
  base: string,
  source: AlertSource,
  severity: AlertInput['severity'],
) {
  const at = new Date().toISOString()
  return async (external_event_id: string, kind: AlertInput['kind'] = 'FAILURE') => {
    const message: AlertInput = {
      external_event_id,
      kind,
      service_id: source.service_id,
      severity,
      fingerprint: 'checkout-db',
      occurred_at: at,
      summary: 'Недоступен шлюз оплаты',
    }
    const data = Buffer.from(JSON.stringify(message))
    const now = Math.floor(Date.now() / 1000)
    const response = await request.post(base + '/ops/alerts', {
      data,
      headers: {
        'content-type': 'application/json',
        'x-connection-id': source.id,
        'x-timestamp': String(now),
        'x-signature': signWebhook(source.signing_secret!, data, now),
      },
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as AlertResult
  }
}

test('S2-02: подключение мониторинга, группировка сигналов, ручное открытие SEV3 и восстановление источника', async ({
  page,
  request,
}) => {
  const f = await roster(page, 'MON')
  const service = await f.create()
  await page.goto(f.route + '?service=' + service.id + '&tab=connections')
  await btn(page, 'Добавить источник').press('Enter')
  const form = page.getByRole('dialog')
  await form.getByLabel('Название источника').fill('Доступность шлюза')
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/sources'),
  )
  await btn(form, 'Создать').press('Enter')
  const source = (await (await response).json()) as AlertSource
  await form.getByRole('checkbox').check()
  await form.getByText('Закрыть', { exact: true }).press('Enter')
  await expect(form).toHaveCount(0)
  const send = alerts(request, f.root, source, 'SEV3')
  const first = await send('first')
  expect(first.incident_id).toBeNull()
  expect(await send('first')).toEqual(first)
  expect((await send('second')).group_id).toBe(first.group_id)
  await btn(page, 'Инциденты').press('Enter')
  await expect(page.getByRole('region', { name: 'Группы сигналов' })).toContainText('Сигналов · 2')
  await capture(page, 'ops-groups')
  await btn(page, 'Открыть инцидент').press('Enter')
  await expect(form).toContainText('Недоступен шлюз оплаты')
  await btn(form, 'Открыть').press('Enter')
  await expect(page).toHaveURL(/[?&]incident=[a-f0-9-]+/)
  const id = new URL(page.url()).searchParams.get('incident')!
  await send('recovered', 'RECOVERY')
  await page.reload()
  await expect(page.getByRole('region', { name: 'Хронология' })).toContainText('Сигнал восстановления')
  await expect(btn(page, 'Принять инцидент')).toBeEnabled()
  expect((await f.call<Incident>('/ops/incidents/' + id)).state).toBe('DETECTED')
  await btn(page, 'Источники сигналов').press('Enter')
  await btn(page, 'Отключить · Доступность шлюза').press('Enter')
  await btn(form, 'Отключить').press('Enter')
  await expect(form).toHaveCount(0)
  await expect(page.getByText('Отключён', { exact: true })).toBeVisible()
})

test('S2-04 S2-05: SEV1, публичное сообщение, разбор, последующая задача, независимое закрытие проблемы', async ({
  page,
  request,
}) => {
  test.setTimeout(120000)
  const f = await roster(page, 'OUT')
  const service = await f.create()
  const portal = await f.createPortal()
  await f.call('/service/portals/' + portal.id + '/profiles', 'POST', { user_id: f.me.user.id })
  const ticket = await f.call<PortalRequest>('/portal/' + f.slug + '/requests', 'POST', {
    request_type_id: portal.services[0]!.id,
    form_revision_id: portal.services[0]!.form_revision_id,
    answers: { summary: 'Не проходит оплата', description: 'Банк отклонил перевод' },
    attachment_ids: [],
  })
  const source = await f.call<AlertSource>('/ops/services/' + service.id + '/sources', 'POST', {
    name: 'Внешний мониторинг',
  })
  const send = alerts(request, f.root, source, 'SEV1')
  const id = (await send('gateway')).incident_id!
  expect(id).toBeTruthy()
  const url = f.route + '?service=' + service.id + '&tab=incidents&incident=' + id
  await page.goto(url)
  const form = page.getByRole('dialog')
  const record = () => f.call<Incident>('/ops/incidents/' + id)
  const accept = btn(page, 'Принять инцидент')
  await expect(accept).toBeEnabled({ timeout: 15000 })
  const [acknowledged] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/ops/incidents/' + id + '/ack'),
      { timeout: 30000 },
    ),
    accept.press('Enter'),
  ])
  expect(acknowledged.status()).toBe(200)
  expect(await acknowledged.json()).toMatchObject({ id, state: 'ACKNOWLEDGED' })
  await expect(btn(page, 'Отметить восстановление')).toBeEnabled({ timeout: 15000 })
  await btn(page, 'Привязать обращение').press('Enter')
  await form.getByLabel('Поиск обращения').fill('оплата')
  await form.getByRole('radio', { name: /Не проходит оплата/ }).check()
  await btn(form, 'Привязать').press('Enter')
  await expect(form).toHaveCount(0)
  await btn(page, 'Сообщить клиентам').press('Enter')
  await form.getByLabel('Описание влияния').fill('Переводы временно недоступны')
  await form.getByLabel('Следующее обновление', { exact: true }).fill('2031-02-02T10:00')
  await form.getByRole('checkbox', { name: /Не проходит оплата/ }).check()
  await expect(btn(form, 'Отправить')).toBeDisabled()
  await form.getByRole('checkbox', { name: 'Подтверждаю отправку клиентам' }).check()
  await btn(form, 'Отправить').press('Enter')
  await expect(form).toHaveCount(0)
  expect(
    JSON.stringify(await f.call<PortalRequest>('/portal/' + f.slug + '/requests/' + ticket.id)),
  ).toContain('Переводы временно недоступны')
  await btn(page, 'Отметить восстановление').press('Enter')
  await expect(btn(page, 'Закрыть инцидент')).toBeDisabled()
  await btn(page, 'Заполнить разбор').press('Enter')
  await form.getByLabel('Хронология разбора').fill('Переключили резервную базу')
  await form.getByLabel('Выводы').fill('Контролировать задержку репликации')
  await btn(form, 'Сохранить').press('Enter')
  await expect(form).toHaveCount(0)
  await expect(btn(page, 'Закрыть инцидент')).toBeDisabled()
  await btn(page, 'Создать задачу').last().press('Enter')
  await form.getByLabel('Что сделать').fill('Добавить метрику репликации')
  await form.getByLabel('Ответственный', { exact: true }).selectOption(f.ivan)
  await form.getByLabel('Срок', { exact: true }).fill('2031-02-03')
  await btn(form, 'Создать').press('Enter')
  await expect(form).toHaveCount(0)
  await expect(btn(page, 'Закрыть инцидент')).toBeEnabled()
  await capture(page, 'ops-incident')
  await btn(page, 'Создать проблему').press('Enter')
  await form.getByLabel('Название проблемы').fill('Отставание репликации')
  await form.getByLabel('Первопричина').fill('Нехватка места')
  await form.getByLabel('Обходное решение').fill('Удаление временных файлов')
  await expect(btn(form, 'Создать')).toBeEnabled()
  const problemResponse = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/ops/problems'),
  )
  await btn(form, 'Создать').press('Enter')
  expect((await problemResponse).status()).toBe(201)
  await expect(form).toHaveCount(0)
  await expect(page.getByText(/Отставание репликации/).first()).toBeVisible()
  await btn(page, 'Закрыть инцидент').press('Enter')
  await btn(form, 'Закрыть инцидент').press('Enter')
  await expect(form).toHaveCount(0)
  expect(await record()).toMatchObject({
    state: 'CLOSED',
    actions: [{ owner: { id: f.ivan } }],
    problems: [{ summary: 'Отставание репликации' }],
  })
  await btn(page, 'Проблемы').press('Enter')
  await expect(page.getByText('Нехватка места', { exact: true })).toBeVisible()
  await capture(page, 'ops-problems')
  await btn(page, 'Закрыть проблему').press('Enter')
  await btn(form, 'Закрыть проблему').press('Enter')
  await expect(form).toHaveCount(0)
  const current = await f.call<OpsWorkspace>(
    '/ops/services/' + service.id + '/workspace?section=problems&include_closed=true',
  )
  expect(current.problems.data[0]?.closed).toBe(true)
})
