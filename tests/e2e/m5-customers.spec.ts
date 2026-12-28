import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import type { CustomerProfile, ServiceRequest, CustomerOrg } from '../../packages/contracts/src/service.js'
import type { KnowledgeArticle } from '../../packages/contracts/src/service-knowledge.js'
import type { ChannelAck, ChannelIssued } from '../../packages/contracts/src/service-channels.js'
import type { Member, Transition } from '../../packages/contracts/src/types.js'
import { signWebhook } from '../../packages/adapters/src/integration-security.js'
import { origin } from './m1-api.js'
import { action } from './action.js'
import { desk, btn, capture, openCustomer } from './m5-service-helpers.js'

async function clients(f: Awaited<ReturnType<typeof desk>>) {
  const members = (await f.call<{ data: Member[] }>('/members?limit=100')).data
  const portal = await f.createPortal()
  const profile = (email: string) =>
    f.call<CustomerProfile>('/service/portals/' + portal.id + '/profiles', 'POST', {
      user_id: members.find((m) => m.email === email)!.user_id,
    })
  return { portal, profile: await profile('customer@north.test'), second: await profile('second@north.test') }
}

test('S1-03: профиль, организация клиента и совместный доступ только по явной команде', async ({
  page,
  browser,
}) => {
  test.setTimeout(80000)
  const f = await desk(page, 'ORG')
  const { portal, profile, second } = await clients(f)
  await page.goto(f.path + '/service')
  await btn(page, 'Клиенты').press('Enter')
  const card = page.getByRole('article').filter({ hasText: profile.name })
  await btn(card, 'Открыть профиль').press('Enter')
  const form = page.getByRole('dialog')
  await form.getByLabel('Продукты').fill('Контур\nМобильная версия')
  await form.getByLabel('Условия обслуживания').fill('Ежедневно')
  await form.getByLabel('Внутренние заметки').fill('Только для специалиста')
  await btn(form, 'Сохранить').press('Enter')
  await expect(form).toHaveCount(0)
  const saved = await f.call<CustomerProfile>('/service/profiles/' + profile.id)
  expect(saved.products).toEqual(['Контур', 'Мобильная версия'])
  expect(saved.terms).toBe('Ежедневно')
  await btn(page, 'Организации клиентов').press('Enter')
  await btn(page, 'Создать организацию').press('Enter')
  await form.getByLabel('Название организации').fill('Партнёры')
  await form.getByRole('checkbox', { name: new RegExp(profile.name) }).check()
  await form.getByRole('checkbox', { name: new RegExp(second.name) }).check()
  await capture(page, 'customer-organization')
  await btn(form, 'Создать').press('Enter')
  await expect(form).toHaveCount(0)
  const org = (await f.call<{ data: CustomerOrg[] }>('/service/portals/' + portal.id + '/organizations'))
    .data[0]!
  expect(org.user_ids.sort()).toEqual([profile.user_id, second.user_id].sort())
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  const peer = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const verified = await openCustomer(reader)
    await reader.goto(f.portalPath + '/new/' + portal.services[0]!.id)
    await reader.getByRole('textbox', { name: 'Тема', exact: true }).fill('Пропал доступ')
    await btn(reader, 'Проверить обращение').press('Enter')
    await btn(reader, 'Отправить обращение').press('Enter')
    await expect(reader.getByRole('heading', { name: 'Пропал доступ' })).toBeVisible()
    expect(await reader.locator('body').textContent()).not.toContain('Только для специалиста')
    const verifyPeer = await openCustomer(peer, 'second@north.test')
    await peer.goto(f.portalPath + '/requests')
    await expect(peer.getByText('Обращений нет', { exact: true })).toBeVisible()
    await reader.bringToFront()
    const organization = reader.getByLabel('Организация клиента')
    await organization.selectOption(org.id)
    await expect(organization).toHaveValue(org.id)
    // Watch the short-lived announcement during the interaction. WebKit can
    // finish the click or expose the body after the live region has cleared.
    const [shared] = await Promise.all([
      action(reader, btn(reader, 'Сохранить'), 'PUT', '/share'),
      expect(reader.getByRole('status').getByText('Доступ обновлён')).toBeVisible({ timeout: 20000 }),
    ])
    expect((await shared.json()).shared_org?.id).toBe(org.id)
    await expect(reader.locator('.svc-line').getByText(org.name, { exact: true })).toBeVisible()
    await peer.bringToFront()
    await peer.reload()
    await expect(peer.getByRole('link', { name: /Пропал доступ/ })).toBeVisible()
    await f.call(
      '/service/organizations/' + org.id,
      'PUT',
      { name: org.name, active: true, user_ids: [profile.user_id] },
      org.version,
    )
    await peer.reload()
    await expect(peer.getByText('Обращений нет', { exact: true })).toBeVisible()
    verified()
    verifyPeer()
  } finally {
    await reader.close()
    await peer.close()
  }
})
test('S1-09: предложение статьи до отправки, ссылка агента, оценка статьи и закрытого обращения', async ({
  page,
  browser,
}) => {
  test.setTimeout(80000)
  const f = await desk(page, 'KBN')
  const { portal } = await clients(f)
  const article = await f.call<KnowledgeArticle>('/service/projects/' + f.project.id + '/articles', 'POST', {
    title: 'Синхронизация',
    body: 'Откройте настройки обновления',
    language: 'ru',
    audience: 'BRAND',
    organization_ids: [],
    state: 'PUBLISHED',
    portal_id: portal.id,
  })
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const verified = await openCustomer(reader)
    await reader.goto(f.portalPath + '/new/' + portal.services[0]!.id)
    await reader.getByRole('textbox', { name: 'Тема', exact: true }).fill(article.title)
    await btn(reader, article.title).press('Enter')
    await expect(reader.getByRole('heading', { name: article.title })).toBeVisible()
    await capture(reader, 'portal-suggestions')
    await btn(reader, 'Проверить обращение').press('Enter')
    await btn(reader, 'Отправить обращение').press('Enter')
    await expect(reader).toHaveURL(/\/requests\/[0-9a-f-]+$/)
    const id = reader.url().split('/').at(-1)!
    const request = await f.call<ServiceRequest>('/service/requests/' + id)
    await page.bringToFront()
    await page.goto(f.path + '/queues?request=' + id)
    const form = page.getByRole('dialog')
    await form.locator('summary').filter({ hasText: 'Поделиться статьёй' }).press('Enter')
    await form.getByLabel('Статья', { exact: true }).selectOption(article.id)
    await btn(form, 'Отправить клиенту').press('Enter')
    await expect(page.getByText('Сообщение опубликовано', { exact: true })).toBeVisible()
    await reader.bringToFront()
    await reader.reload()
    await reader.getByRole('link', { name: 'Прочитать статью' }).press('Enter')
    await expect(reader.getByText(article.body, { exact: true })).toBeVisible()
    await btn(reader, 'Да').press('Enter')
    await expect(reader.getByText(/Спасибо за оценку/)).toBeVisible()
    const route = '/issues/' + request.issue_id
    const issue = await f.call<{ version: number }>(route)
    const transitions = await f.call<{ data: Transition[] }>(route + '/transitions')
    const transition = transitions.data.find((item) => item.to_status.category === 'DONE')!
    await f.call(
      route + '/transitions',
      'POST',
      { transition_id: transition.id, fields: { resolution_id: f.project.resolutions[0]!.id } },
      issue.version,
    )
    await reader.bringToFront()
    await reader.goto(f.portalPath + '/requests/' + id)
    const score = reader.getByRole('radio', { name: '5', exact: true })
    await score.press('Space')
    await expect(score).toBeChecked()
    const comment = reader.getByLabel('Комментарий')
    await comment.fill('Спасибо', { timeout: 20000 })
    await expect(comment).toHaveValue('Спасибо')
    const submit = btn(reader, 'Отправить оценку')
    await expect(submit).toBeEnabled()
    await submit.focus({ timeout: 20000 })
    await expect(submit).toBeFocused()
    // Submission removes the form. Send the key to the focused control, and
    // supervise the key and the matching request together through unmount.
    const [rating] = await Promise.all([
      reader.waitForResponse(
        (r) => r.url().endsWith('/requests/' + id + '/rating') && r.request().method() === 'POST',
        { timeout: 30000 },
      ),
      reader.keyboard.press('Enter'),
    ])
    expect(rating.status()).toBe(200)
    expect(await rating.json()).toMatchObject({ score: 5, comment: 'Спасибо' })
    await expect(reader.getByText('Ваша оценка · 5/5')).toBeVisible()
    await expect(reader.getByText('Спасибо', { exact: true })).toBeVisible()
    await expect(submit).toHaveCount(0)
    await capture(reader, 'portal-rating')
    verified()
  } finally {
    await reader.close()
  }
})
test('S1-02: клиент проверяет содержание неподтверждённого письма до обработки', async ({
  request,
  page,
  browser,
}) => {
  const f = await desk(page, 'EML')
  const { portal, profile } = await clients(f)
  const channel = await f.call<ChannelIssued>('/service/projects/' + f.project.id + '/channels', 'POST', {
    name: 'Почта',
    kind: 'EMAIL',
    portal_id: portal.id,
    request_type_id: portal.services[0]!.id,
  })
  const at = Math.floor(Date.now() / 1000)
  const envelope = JSON.stringify({
    external_event_id: randomUUID(),
    sender_email: profile.email,
    sender_verified: false,
    subject: 'Доступ к отделу',
    body: 'Новый сотрудник',
  })
  const response = await request.post(f.root + '/service/channels/' + channel.id + '/messages', {
    data: envelope,
    headers: {
      'Content-Type': 'application/json',
      'x-timestamp': String(at),
      'x-signature': signWebhook(channel.signing_secret!, Buffer.from(envelope), at),
    },
  })
  expect(response.status()).toBe(202)
  expect(((await response.json()) as ChannelAck).state).toBe('QUARANTINED')
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const verified = await openCustomer(reader)
    await reader.goto(f.portalPath + '/messages')
    await expect(reader.getByText('Новый сотрудник', { exact: true })).toBeVisible()
    await capture(reader, 'portal-verify')
    await btn(reader, 'Подтверждаю отправку').press('Enter')
    await expect(reader.getByText('Нет сообщений для подтверждения')).toBeVisible()
    await reader.getByRole('link', { name: 'Мои обращения' }).press('Enter')
    await expect(reader.getByRole('link', { name: /Доступ к отделу/ })).toBeVisible()
    verified()
  } finally {
    await reader.close()
  }
})

test('S1-08: назначенный клиент согласует по ссылке только после подтверждения и не видит карточку чужой заявки', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const f = await desk(page, 'VTR')
  const { portal, second } = await clients(f)
  await page.goto(f.path + '/settings')
  await btn(page, 'Настроить процесс').press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Рабочий процесс' })
  await btn(dialog, 'Создать черновик').press('Enter')
  await btn(dialog, 'Согласования').press('Enter')
  await dialog.getByLabel('Статус согласования').selectOption({ label: 'Ожидает клиента' })
  await btn(dialog, 'Добавить согласование').press('Enter')
  await dialog.getByLabel('Согласующий Анна', { exact: true }).uncheck()
  await dialog.getByLabel('Согласующий ' + second.name, { exact: true }).check()
  await dialog.getByLabel('При согласовании', { exact: true }).selectOption({ label: 'Решить → Решена' })
  await dialog
    .getByLabel('При отказе', { exact: true })
    .selectOption({ label: 'Продолжить работу → В работе' })
  await dialog.getByLabel('Резолюция при согласовании').selectOption(f.project.resolutions[0]!.id)
  await capture(page, 'portal-workflow')
  await btn(dialog, 'Сохранить и проверить').press('Enter')
  await expect(dialog.getByText('Ошибок нет', { exact: true })).toBeVisible()
  await btn(dialog, 'Опубликовать').press('Enter')
  await btn(page.getByRole('dialog', { name: 'Опубликовать процесс?' }), 'Подтвердить публикацию').press(
    'Enter',
  )
  await expect(dialog).toBeHidden()
  const author = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  const voter = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await author.bringToFront()
    const checkAuthor = await openCustomer(author)
    await author.goto(f.portalPath + '/new/' + portal.services[0]!.id)
    await author.getByRole('textbox', { name: 'Тема', exact: true }).fill('Проверить поставку')
    await author.getByRole('textbox', { name: 'Описание', exact: true }).fill('Внутренний расчёт комиссии')
    await btn(author, 'Проверить обращение').press('Enter')
    await btn(author, 'Отправить обращение').press('Enter')
    await expect(author).toHaveURL(/\/requests\/[0-9a-f-]+$/)
    const id = author.url().split('/').at(-1)!
    const item = await f.call<ServiceRequest>('/service/requests/' + id)
    const route = '/issues/' + item.issue_id
    const issue = await f.call<{ version: number }>(route)
    const transitions = await f.call<{ data: Transition[] }>(route + '/transitions')
    const transition = transitions.data.find((row) => row.to_status.code === 'WAITING_CUSTOMER')!
    await f.call(route + '/transitions', 'POST', { transition_id: transition.id, fields: {} }, issue.version)
    await voter.bringToFront()
    const verify = await openCustomer(voter, 'second@north.test')
    const votes: string[] = []
    voter.on('request', (req) => {
      if (req.url().endsWith('/votes')) votes.push(req.method())
    })
    await voter.goto(f.portalPath + '/approvals')
    await voter.getByRole('link', { name: /Проверить поставку/ }).press('Enter')
    await voter.reload()
    await expect(voter.getByRole('heading', { name: 'Проверить поставку' })).toBeVisible()
    expect(await voter.locator('body').textContent()).not.toContain('Внутренний расчёт комиссии')
    await voter.getByRole('radio', { name: 'Одобрить' }).check()
    await voter.getByLabel('Комментарий').fill('Подтверждаю')
    await capture(voter, 'portal-decision')
    expect(votes).toEqual([])
    await btn(voter, 'Подтвердить решение').press('Space')
    await expect(voter.getByText('Согласовано', { exact: true })).toBeVisible()
    expect(votes).toEqual(['POST'])
    await voter.goto(f.portalPath + '/requests')
    await expect(voter.getByText('Обращений нет', { exact: true })).toBeVisible()
    checkAuthor()
    verify()
  } finally {
    await author.close()
    await voter.close()
  }
})

test('S1-01: агент прикладывает форму отдельно клиенту и команде, клиент получает только открытую редакцию', async ({
  page,
  browser,
}) => {
  test.setTimeout(80000)
  const f = await desk(page, 'XFM')
  const { portal } = await clients(f)
  const revision = portal.services[0]!.form_revision_id
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const verified = await openCustomer(reader)
    await reader.goto(f.portalPath + '/new/' + portal.services[0]!.id)
    await reader.getByRole('textbox', { name: 'Тема', exact: true }).fill('Помогите с обновлением')
    await btn(reader, 'Проверить обращение').press('Enter')
    await btn(reader, 'Отправить обращение').press('Enter')
    await expect(reader).toHaveURL(/\/requests\/[0-9a-f-]+$/)
    const id = reader.url().split('/').at(-1)!
    await page.bringToFront()
    await page.goto(f.path + '/queues?request=' + id)
    const dialog = page.getByRole('dialog')
    await dialog.locator('summary').filter({ hasText: 'Приложить форму' }).press('Enter')
    const add = dialog.locator('details').filter({ hasText: 'Приложить форму' })
    await add.getByLabel('Дополнительная форма').selectOption(revision)
    await expect(add.getByRole('radio', { name: 'Для команды' })).toBeChecked()
    await btn(add, 'Приложить форму').press('Enter')
    await expect(dialog.locator('summary').filter({ hasText: 'Для команды' })).toBeVisible()
    await add.getByLabel('Дополнительная форма').selectOption(revision)
    await add.getByRole('radio', { name: 'Для клиента' }).check()
    await btn(add, 'Приложить форму').press('Enter')
    await expect(dialog.locator('summary').filter({ hasText: 'Для клиента' })).toBeVisible()
    await reader.bringToFront()
    await reader.reload()
    const extra = reader.locator('details').filter({ hasText: 'Ожидает заполнения' })
    await expect(extra).toHaveCount(1)
    await extra.locator('summary').click({ timeout: 20000 })
    await expect(extra).toHaveAttribute('open', '')
    const topic = extra.getByRole('textbox', { name: 'Тема', exact: true })
    await expect(topic).toBeVisible()
    await expect(topic).toBeEditable({ timeout: 20000 })
    await topic.fill('Дополнительный адрес', { timeout: 20000 })
    await expect(topic).toHaveValue('Дополнительный адрес')
    const submit = btn(extra, 'Отправить ответы')
    await expect(submit).toBeEnabled()
    const [response] = await Promise.all([
      reader.waitForResponse(
        (r) =>
          r.request().method() === 'POST' &&
          r.url().includes('/requests/' + id + '/forms/') &&
          r.url().endsWith('/answers'),
        { timeout: 30000 },
      ),
      submit.click({ timeout: 20000 }),
    ])
    expect(response.status()).toBe(200)
    await expect(reader.locator('summary').filter({ hasText: 'Ответы сохранены' })).toBeVisible()
    const updated = await f.call<ServiceRequest>('/service/requests/' + id)
    expect(updated.forms.find((form) => form.visibility === 'SHARED')?.answers?.summary).toBe(
      'Дополнительный адрес',
    )
    expect(updated.forms.find((form) => form.visibility === 'INTERNAL')?.answers).toBeNull()
    verified()
  } finally {
    await reader.close()
  }
})
