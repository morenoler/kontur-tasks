import { test, expect } from '@playwright/test'
import type { Asset, AssetSchema, IssueAssets } from '../../packages/contracts/src/assets.js'
import type { PortalRequest, ServiceRequest } from '../../packages/contracts/src/service.js'
import type { WorkflowDraft } from '../../packages/contracts/src/workflows.js'
import type { Member, Transition } from '../../packages/contracts/src/types.js'
import type { SlaHistory } from '../../packages/contracts/src/service-queues.js'
import { origin, signIn } from './m1-api.js'
import { registry } from './m5-asset-helpers.js'
import { btn, capture, openCustomer } from './m5-service-helpers.js'

test('S3-01 S3-03: создание схемы и объекта, проверка типов, правка истории и фильтрация AQL', async ({
  page,
}) => {
  const f = await registry(page, 'DEV')
  await page.goto(f.route)
  await btn(page, 'Создать схему').press('Enter')
  const form = page.getByRole('dialog')
  await btn(form, 'Шаблон оборудования').press('Enter')
  await form.getByLabel('Название схемы').fill(f.input.name)
  await form.getByLabel('Ключ схемы').fill(f.key)
  await capture(page, 'asset-schema')
  const created = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/asset-schemas'),
  )
  await btn(form, 'Сохранить').press('Enter')
  const schema = (await (await created).json()) as AssetSchema
  expect(schema.types[0]?.key).toBe('Laptop')
  await expect(form).toHaveCount(0)
  await f.asset(schema, 'SMALL-' + f.key, 4)
  await btn(page, 'Добавить актив').press('Enter')
  const id = 'PORTABLE-' + f.key
  await form.getByLabel('Ключ актива').fill(id)
  await expect(btn(form, 'Сохранить')).toBeDisabled()
  await form.getByLabel('Серийный номер', { exact: true }).fill('SN-' + id)
  await form.getByLabel('Оперативная память, ГБ', { exact: true }).fill('16')
  await capture(page, 'asset-item')
  await btn(form, 'Сохранить').press('Enter')
  await expect(form).toHaveCount(0)
  await expect(page.getByRole('heading', { name: id })).toBeVisible()
  await btn(page, 'Изменить актив').press('Enter')
  await form.getByLabel('Оперативная память, ГБ', { exact: true }).fill('32')
  await btn(form, 'Сохранить').press('Enter')
  await expect(form).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'История актива' })).toContainText('32')
  await btn(page, 'Ко всем активам').press('Enter')
  await btn(page, 'AQL').press('Enter')
  await page.getByLabel('Запрос AQL').fill('type = "Laptop" AND status = "AVAILABLE" AND attr.ram_gb >= 16')
  await btn(page, 'Найти').press('Enter')
  const hits = page.getByRole('region', { name: 'Результаты AQL' })
  await expect(btn(hits, id)).toBeVisible()
  await expect(btn(hits, 'SMALL-' + f.key)).toHaveCount(0)
  await capture(page, 'asset-aql')
})

test('S3-01: ручные связи, раскрытие графа по одному уровню и устранение циклов', async ({ page }) => {
  const f = await registry(page, 'NET')
  const schema = await f.schema()
  const [a, b, c] = await Promise.all(['A', 'B', 'C'].map((key) => f.asset(schema, key + '-' + f.key)))
  const connect = (from: Asset, to: Asset) =>
    f.call('/assets/' + from.id + '/links', 'POST', { target_id: to.id, kind: 'USES' }, from.version)
  await connect(b!, c!)
  await connect(await f.call<Asset>('/assets/' + c!.id), a!)
  await page.goto(f.route + '?schema=' + schema.id + '&asset=' + a!.id)
  await btn(page, 'Добавить связь').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Поиск актива').fill(b!.asset_key)
  await dialog.getByRole('radio', { name: new RegExp(b!.asset_key) }).check()
  await btn(dialog, 'Связать').press('Enter')
  await expect(dialog).toHaveCount(0)
  const graph = page.getByRole('region', { name: 'Связанные активы' })
  await graph.getByLabel('Направление').selectOption('OUT')
  await expect(btn(graph, 'Раскрыть · ' + b!.asset_key)).toBeVisible()
  await expect(btn(graph, c!.asset_key)).toHaveCount(0)
  await btn(graph, 'Раскрыть · ' + b!.asset_key).press('Enter')
  await expect(btn(graph, c!.asset_key)).toBeVisible()
  await btn(graph, 'Раскрыть · ' + c!.asset_key).press('Enter')
  await expect(graph.getByText(a!.asset_key, { exact: true })).toHaveCount(1)
  await capture(page, 'asset-graph')
  await btn(graph, 'Удалить связь · ' + b!.asset_key + ' · USES').press('Enter')
  await btn(dialog, 'Удалить').press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(btn(graph, b!.asset_key)).toHaveCount(0)
})

test('S3-02: привязка актива к задаче не назначает его, выдача клиенту и возврат в ремонт', async ({
  page,
}) => {
  const f = await registry(page, 'ITM')
  const schema = await f.schema()
  const laptop = await f.asset(schema, 'LAP-' + f.key)
  const portal = await f.createPortal()
  await f.call('/service/portals/' + portal.id + '/profiles', 'POST', { user_id: f.me.user.id })
  const request = await f.call<PortalRequest>('/portal/' + f.slug + '/requests', 'POST', {
    request_type_id: portal.services[0]!.id,
    form_revision_id: portal.services[0]!.form_revision_id,
    answers: { summary: 'Нужен ноутбук', description: 'Для проектной работы' },
    attachment_ids: [],
  })
  const ticket = await f.call<ServiceRequest>('/service/requests/' + request.id)
  await page.goto('/t/north/i/' + ticket.key)
  await btn(page, 'Привязать актив').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Поиск актива').fill(laptop.asset_key)
  await dialog.getByRole('radio', { name: new RegExp(laptop.asset_key) }).check()
  await btn(dialog, 'Привязать').press('Enter')
  await expect(dialog).toHaveCount(0)
  const assets = await f.call<IssueAssets>('/issues/' + ticket.issue_id + '/assets')
  expect(assets.data[0]).toMatchObject({ asset_key: laptop.asset_key, owner_id: null, status: 'AVAILABLE' })
  await page.getByRole('link', { name: laptop.asset_key, exact: true }).click()
  await btn(page, 'Выдать актив').press('Enter')
  await dialog.getByLabel('Поиск обращения').fill('ноутбук')
  await dialog.getByRole('radio', { name: ticket.key + ' · Нужен ноутбук', exact: true }).check()
  await dialog.getByLabel('Получатель').selectOption(f.me.user.id)
  await capture(page, 'asset-loan')
  await btn(dialog, 'Выдать').press('Enter')
  await expect(dialog).toHaveCount(0)
  const check = () => f.call<Asset>('/assets/' + laptop.id)
  expect(await check()).toMatchObject({
    status: 'ASSIGNED',
    owner_id: f.me.user.id,
    active_loan: { request_id: ticket.id },
  })
  await btn(page, 'Оформить возврат').press('Enter')
  await dialog.getByLabel('После возврата').selectOption('REPAIR')
  await btn(dialog, 'Вернуть').press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(await check()).toMatchObject({ status: 'REPAIR', owner_id: null, active_loan: null })
  await expect(btn(page, 'Выдать актив')).toHaveCount(0)
  await capture(page, 'asset-return')
})

test('AC-Q2-05: клиент запрашивает ноутбук, руководитель согласует, агент выдаёт и отвечает, другой клиент не видит данные', async ({
  page,
  browser,
}) => {
  test.setTimeout(180000)
  const f = await registry(page, 'REQ', true)
  const portal = await f.createPortal()
  const members = (await f.call<{ data: Member[] }>('/members?limit=100')).data
  const customer = members.find((item) => item.email === 'customer@north.test')!.user_id
  const other = members.find((item) => item.email === 'second@north.test')!.user_id
  for (const user_id of [customer, other])
    await f.call('/service/portals/' + portal.id + '/profiles', 'POST', { user_id })
  const draft = await f.call<WorkflowDraft>('/schemes/' + f.project.scheme_id + '/drafts', 'POST', {})
  const status = (code: string) => f.project.statuses.find((item) => item.code === code)!.id
  const review = draft.graph.states.find((row) => row.status_id === status('WAITING_CUSTOMER'))!
  const to = (code: string) =>
    draft.graph.transitions.find(
      (row) => row.from_status_id === review.status_id && row.to_status_id === status(code),
    )!.code
  review.approval = {
    policy: 'ALL',
    voters: [f.me.user.id],
    approve: { code: to('IN_PROGRESS') },
    reject: { code: to('RESOLVED'), resolution_id: f.project.resolutions[0]!.id },
    cancel: [],
  }
  const route = '/drafts/' + draft.id
  const saved = await f.call<WorkflowDraft>(route, 'PATCH', { graph: draft.graph }, draft.version)
  expect((await f.call<{ valid: boolean }>(route + '/validate', 'POST', {})).valid).toBe(true)
  await f.call(route + '/publish', 'POST', {}, saved.version)
  const schema = await f.schema()
  const device = await f.asset(schema, 'LT-' + f.key)
  const options = { baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' }
  const reader = await browser.newPage(options)
  const agent = await browser.newPage(options)
  const stranger = await browser.newPage(options)
  try {
    await reader.bringToFront()
    const onlyPortal = await openCustomer(reader)
    await reader.goto(f.portalPath + '/new/' + portal.services[0]!.id)
    const summary = 'Ноутбук для работы ' + f.key
    await reader.getByRole('textbox', { name: 'Тема', exact: true }).fill(summary)
    await reader.getByRole('textbox', { name: 'Описание', exact: true }).fill('Нужен компьютер для поездки')
    await btn(reader, 'Проверить обращение').press('Enter')
    await btn(reader, 'Отправить обращение').press('Enter')
    await expect(reader).toHaveURL(/\/requests\/[0-9a-f-]+$/)
    const id = reader.url().split('/').at(-1)!
    const ticket = await f.call<ServiceRequest>('/service/requests/' + id)
    await agent.bringToFront()
    const ivan = await signIn(agent, 'ivan@north.test')
    const move = async (code: string, fields: Record<string, string>) => {
      const issue = '/issues/' + ticket.issue_id
      const current = await ivan.call<{ version: number }>(issue)
      const steps = await ivan.call<{ data: Transition[] }>(issue + '/transitions')
      const transition_id = steps.data.find((row) => row.to_status.code === code)!.id
      await ivan.call(issue + '/transitions', 'POST', { transition_id, fields }, current.version)
    }
    await move('WAITING_CUSTOMER', {})
    await page.bringToFront()
    await page.goto('/t/north/i/' + ticket.key)
    await btn(page.getByRole('region', { name: 'Согласование', exact: true }), 'Согласовать').press('Enter')
    const vote = page.getByRole('dialog', { name: 'Согласовать задачу?' })
    await vote.getByLabel('Комментарий к решению').fill('Одобряю выдачу')
    await btn(vote, 'Подтвердить решение').press('Enter')
    await expect(vote).toBeHidden()
    await agent.bringToFront()
    await agent.goto(f.route + '?schema=' + schema.id + '&asset=' + device.id)
    await btn(agent, 'Выдать актив').press('Enter')
    const dialog = agent.getByRole('dialog')
    await dialog.getByLabel('Поиск обращения').fill(summary)
    await dialog.getByRole('radio', { name: ticket.key + ' · ' + summary, exact: true }).check()
    await dialog.getByLabel('Получатель').selectOption(customer)
    await btn(dialog, 'Выдать').press('Enter')
    await expect(dialog).toHaveCount(0)
    expect(await ivan.call<Asset>('/assets/' + device.id)).toMatchObject({
      status: 'ASSIGNED',
      owner_id: customer,
      active_loan: { request_id: id },
    })
    await agent.goto(f.path + '/queues?request=' + id)
    await dialog.getByLabel('Текст сообщения').fill('Серийный номер только для команды')
    await btn(dialog, 'Сохранить заметку').press('Enter')
    await expect(dialog.locator('.discussion').getByText('Серийный номер только для команды')).toBeVisible()
    await dialog.getByRole('radio', { name: 'Ответ клиенту' }).check()
    await dialog.getByLabel('Текст сообщения').fill('Ноутбук готов к выдаче')
    await btn(dialog, 'Предпросмотр ответа').press('Enter')
    await btn(dialog, 'Отправить клиенту').press('Enter')
    await expect(dialog.getByRole('radio', { name: 'Внутренняя заметка' })).toBeChecked()
    await move('RESOLVED', { resolution_id: f.project.resolutions[0]!.id })
    const history = await ivan.call<SlaHistory>('/service/requests/' + id + '/sla')
    expect(history.cycles.map((row) => [row.metric, row.state])).toEqual([
      ['FIRST_RESPONSE', 'COMPLETED'],
      ['RESOLUTION', 'COMPLETED'],
    ])
    await reader.bringToFront()
    const route = '/portal/' + f.slug + '/requests/' + id + '/loans'
    const [visible] = await Promise.all([
      reader.waitForResponse(
        (r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith(route),
        { timeout: 30000 },
      ),
      reader.goto(f.portalPath + '/requests/' + id),
    ])
    expect(visible.status()).toBe(200)
    expect(await visible.json()).toMatchObject({ data: [{ asset_key: device.asset_key }] })
    const loans = reader.getByRole('region', { name: 'Выданные мне активы' })
    await expect(loans).toContainText(device.asset_key)
    await expect(reader.getByText('Ноутбук готов к выдаче', { exact: true })).toHaveCount(1)
    await expect(reader.getByText('Серийный номер только для команды')).toHaveCount(0)
    await expect(loans).not.toContainText(String(device.attributes.serial_number))
    await capture(reader, 'portal-loan')
    onlyPortal()
    await stranger.bringToFront()
    const verify = await openCustomer(stranger, 'second@north.test')
    await stranger.goto(f.portalPath + '/requests')
    await expect(stranger.getByText('Обращений нет', { exact: true })).toBeVisible()
    const restricted = f.root + '/portal/' + f.slug + '/requests/' + id
    for (const path of [restricted, restricted + '/loans']) {
      const response = await stranger.request.get(path)
      expect(response.status()).toBe(404)
      expect(await response.text()).not.toContain(device.asset_key)
    }
    verify()
  } finally {
    await Promise.all([reader.close(), agent.close(), stranger.close()])
  }
})
