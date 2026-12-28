import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { FormInfo } from '../../packages/contracts/src/forms.js'
import type { Member } from '../../packages/contracts/src/types.js'
import type { AiReport } from '../../packages/contracts/src/ai-sessions.js'
import type { PortalDialogue } from '../../packages/contracts/src/portal-dialogues.js'
import { origin } from './m1-api.js'
import { desk, openCustomer, btn, capture } from './m5-service-helpers.js'
import { configure, action } from './m6-ai-helpers.js'

async function editField(page: Page, label: string, value: string) {
  const box = page.getByRole('textbox', { name: label, exact: true })
  await expect(box).toBeEditable({ timeout: 15000 })
  await box.press('ControlOrMeta+a')
  await page.keyboard.insertText(value)
  await expect(box).toHaveValue(value)
}

const question = 'Как проверить заказ?'
const quote = 'Откройте раздел «Заказы» в личном кабинете.'
const title = 'Статус заказа'

async function prepare(page: Page, prefix: string) {
  const f = await desk(page, prefix)
  const portal = await f.createPortal()
  const members = (await f.call<{ data: Member[] }>('/members?limit=100')).data
  const customer = members.find((item) => item.email === 'customer@north.test')!
  await f.call('/service/portals/' + portal.id + '/profiles', 'POST', { user_id: customer.user_id })
  await f.call('/service/projects/' + f.project.id + '/articles', 'POST', {
    title,
    body: quote,
    language: 'ru',
    audience: 'BRAND',
    organization_ids: [],
    state: 'PUBLISHED',
    portal_id: portal.id,
  })
  await configure(f.call, f.project.id)
  return { ...f, portal, usage: () => f.call<AiReport>('/organization/ai/usage') }
}

async function ask(reader: Page, portalPath: string, text: string) {
  const guard = await openCustomer(reader)
  await reader.goto(portalPath)
  await reader.getByRole('link', { name: /Спросить помощника/ }).press('Enter')
  await reader.getByRole('textbox', { name: 'Ваш вопрос' }).fill(text)
  await capture(reader, 'dialogue-start')
  const job = await action(reader, btn(reader, 'Задать вопрос'), 'POST', '/dialogues', 201)
  const { id } = await job.json()
  await expect(reader).toHaveURL(portalPath + '/dialogues/' + id)
  return { guard, id }
}

test('S1-10 AC-S1-04 AC-Q2-08: ответ из статьи, отключение модели, правка формы и два повтора подтверждения дают один ключ', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const f = await prepare(page, 'TALK')
  const before = await f.usage()
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const { guard, id } = await ask(reader, f.portalPath, question)
    const cite = reader.getByRole('link', { name: 'Открыть статью · ' + title })
    await expect(cite).toBeVisible({ timeout: 20000 })
    await expect(reader.getByText(quote, { exact: true })).toBeVisible()
    await capture(reader, 'dialogue-answer')
    const follow = 'Где посмотреть список заказов?'
    await reader.getByRole('textbox', { name: 'Другой вопрос по услуге' }).fill(follow)
    await action(reader, btn(reader, 'Задать вопрос'), 'POST', '/messages')
    await expect(cite).toHaveCount(2, { timeout: 20000 })
    await configure(f.call)
    const titleField = reader.getByRole('textbox', { name: 'Тема', exact: true })
    await expect(titleField).toHaveValue(question, { timeout: 22000 })
    const path = f.root + '/portal/' + f.slug + '/dialogues/' + id
    const draft = (await (await reader.request.get(path)).json()) as PortalDialogue
    expect(draft.reason).toBe('UNAVAILABLE')
    const edited = 'Уточнить дату доставки ' + f.key
    await reader.bringToFront()
    await editField(reader, 'Тема', edited)
    await editField(reader, 'Описание', 'Когда приедет курьер?')
    const share = reader.getByRole('checkbox', { name: 'Передать сообщение 2', exact: true })
    await expect(share).not.toBeChecked()
    await share.check()
    await capture(reader, 'dialogue-transfer')
    await btn(reader, 'Проверить обращение').press('Enter')
    await expect(reader.getByText(question, { exact: true })).toHaveCount(0)
    await expect(reader.getByText(follow, { exact: true })).toBeVisible()
    await expect(reader.getByText(edited, { exact: true })).toBeVisible()
    await capture(reader, 'dialogue-review')
    const res = await action(reader, btn(reader, 'Отправить обращение'), 'POST', '/confirm')
    const ticket = await res.json()
    await expect(reader).toHaveURL(f.portalPath + '/requests/' + ticket.id)
    const me = await (await reader.request.get('/api/v1/me')).json()
    for (let i = 0; i < 2; i++) {
      const repeated = await reader.request.post(path + '/confirm', {
        headers: {
          Origin: origin,
          'X-CSRF-Token': me.csrf_token,
          'Idempotency-Key': randomUUID(),
          'If-Match': '"' + draft.version + '"',
        },
        data: res.request().postDataJSON(),
      })
      expect(repeated.status()).toBe(200)
      expect(await repeated.json()).toEqual(ticket)
    }
    const usage = await f.usage()
    expect(usage.monthly_dialogs - before.monthly_dialogs).toBe(1)
    expect(usage.daily_requests - before.daily_requests).toBe(2)
    const requests = await reader.request.get(f.root + '/portal/' + f.slug + '/requests')
    expect((await requests.json()).data.map((item: { key: string }) => item.key)).toEqual([ticket.key])
    await reader.goto(f.portalPath)
    await expect(reader.getByRole('link', { name: /Спросить помощника/ })).toHaveCount(0)
    guard()
    await page.bringToFront()
    await page.goto(f.path + '/queues?request=' + ticket.id)
    const panel = page.getByRole('dialog').locator('.support-shared')
    await panel.locator('summary').press('Enter')
    await expect(panel.getByText(follow, { exact: true })).toBeVisible()
    await expect(panel.getByText(quote, { exact: true })).toBeVisible()
    await expect(panel).not.toContainText(question)
    await capture(page, 'dialogue-agent')
  } finally {
    await reader.close()
  }
})

test('S1-10: клиент вручную передаёт вопрос без переписки и открывает источник в базе знаний', async ({
  page,
  browser,
}) => {
  test.setTimeout(100000)
  const f = await prepare(page, 'LIV')
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const { guard, id } = await ask(reader, f.portalPath, question)
    const url = f.portalPath + '/dialogues/' + id
    const cite = reader.getByRole('link', { name: 'Открыть статью · ' + title })
    await expect(cite).toBeVisible({ timeout: 20000 })
    await cite.press('Enter')
    await expect(reader.getByRole('heading', { name: title })).toBeVisible()
    await expect(reader.getByText(quote, { exact: true })).toBeVisible()
    await reader.goto(url)
    await action(reader, btn(reader, 'Передать специалисту'), 'POST', '/transfer')
    await expect(reader.getByText('Вы выбрали помощь специалиста.')).toBeVisible()
    await btn(reader, 'Проверить обращение').press('Enter')
    await expect(reader.getByText(/Вы не выбрали сообщения/)).toBeVisible()
    await btn(reader, 'Изменить').press('Enter')

    await editField(reader, 'Тема', 'Исправленная тема ' + f.key)
    await btn(reader, 'Проверить обращение').press('Enter')
    const submitted = await action(reader, btn(reader, 'Отправить обращение'), 'POST', '/confirm')
    expect(submitted.request().postDataJSON().shared_turn_ids).toEqual([])
    const ticket = await submitted.json()
    await expect(reader).toHaveURL(f.portalPath + '/requests/' + ticket.id)
    await reader.goto(url)
    await expect(reader.getByRole('link', { name: 'Открыть обращение · ' + ticket.key })).toBeVisible()
    await expect(reader.getByRole('textbox')).toHaveCount(0)
    expect(await f.call('/service/requests/' + ticket.id + '/dialogue')).toMatchObject({ turns: [] })
    guard()
  } finally {
    await reader.close()
    await configure(f.call)
  }
})

test('S1-10: нет подходящих публикаций, клиент проверяет форму без расхода квоты', async ({
  page,
  browser,
}) => {
  test.setTimeout(90000)
  const f = await prepare(page, 'DOCX')
  const before = await f.usage()
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const text = 'Неисправность принтера'
    const { guard } = await ask(reader, f.portalPath, text)
    await expect(reader.getByText(/не нашлось подтверждённого ответа/)).toBeVisible()
    await expect(reader.getByRole('textbox', { name: 'Тема', exact: true })).toHaveValue(text)
    await expect(reader.getByRole('link', { name: /Открыть статью/ })).toHaveCount(0)
    await btn(reader, 'Проверить обращение').press('Enter')
    const submitted = await action(reader, btn(reader, 'Отправить обращение'), 'POST', '/confirm')
    const ticket = await submitted.json()
    await expect(reader).toHaveURL(f.portalPath + '/requests/' + ticket.id)
    expect(await f.usage()).toEqual(before)
    guard()
  } finally {
    await reader.close()
    await configure(f.call)
  }
})

test('S1-01 S1-10: новая редакция формы сохраняет введённую тему и требует перепроверить изменённый вопрос до подтверждения', async ({
  page,
  browser,
}) => {
  test.setTimeout(95000)
  const f = await prepare(page, 'REVQ')
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const { guard } = await ask(reader, f.portalPath, 'Замена принтера')
    const field = (name: string) => reader.getByRole('textbox', { name, exact: true })
    const summary = 'Тема после правки ' + f.key
    await editField(reader, 'Тема', summary)
    await editField(reader, 'Описание', 'Редакция до публикации')
    await btn(reader, 'Проверить обращение').press('Enter')
    const service = f.portal.services[0]!
    const created = await f.call<FormInfo>('/forms', 'POST', {
      project_id: f.project.id,
      type_id: service.type_id,
      title: 'Заявка на оборудование',
      mode: 'MEMBERS',
      questions: [
        { key: 'summary', label: 'Тема', required: true, target: 'summary' },
        { key: 'description', label: 'Данные об устройстве', required: true, target: 'description' },
      ],
    })
    const published = await f.call<FormInfo>('/forms/' + created.id + '/publish', 'POST', {}, created.version)
    await f.call(
      '/service/types/' + service.id,
      'PUT',
      {
        name: service.name,
        project_id: f.project.id,
        form_revision_id: published.current_revision_id,
        enabled: true,
        status_map: service.status_map,
      },
      service.version,
    )
    // The old preview is unusable even before the background refresh arrives.
    const send = btn(reader, 'Отправить обращение')
    if (await send.isVisible()) {
      await action(reader, send, 'POST', '/confirm', 409)
      await btn(reader, 'Обновить форму').press('Enter')
    }
    await expect(field('Данные об устройстве')).toBeVisible({ timeout: 20000 })
    await expect(field('Тема')).toHaveValue(summary)
    await expect(field('Данные об устройстве')).not.toHaveValue('Редакция до публикации')
    await editField(reader, 'Данные об устройстве', 'Нужна замена картриджа')
    await btn(reader, 'Проверить обращение').press('Enter')
    const accepted = await action(reader, send, 'POST', '/confirm')
    expect(accepted.request().postDataJSON()).toMatchObject({
      form_revision_id: published.current_revision_id,
      answers: { summary, description: 'Нужна замена картриджа' },
    })
    const ticket = await accepted.json()
    await expect(reader).toHaveURL(f.portalPath + '/requests/' + ticket.id)
    guard()
  } finally {
    await reader.close()
    await configure(f.call)
  }
})
