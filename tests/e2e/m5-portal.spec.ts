import { test, expect } from '@playwright/test'
import type { PortalRequest, ServicePortal } from '../../packages/contracts/src/service.js'
import { origin } from './m1-api.js'
import { desk, btn, capture, openCustomer } from './m5-service-helpers.js'
test('S1-01 S1-03 S1-04: клиент через отдельный портал создаёт заявку, видит общий ответ, скрытые заметки не меняют версию', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const { path, slug, portalPath, portalInput } = await desk(page, 'HELP')
  await page.goto(path + '/service')
  await btn(page, 'Создать портал').press('Enter')
  const form = page.getByRole('dialog')
  await form.getByLabel('Название портала').fill(portalInput.name)
  await form.getByLabel('Адрес портала').fill(slug)
  await capture(page, 'portal-new')
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/service/brands'),
    { timeout: 30000 },
  )
  await expect(btn(form, 'Создать')).toBeEnabled()
  await btn(form, 'Создать').click()
  const portal = (await (await saved).json()) as ServicePortal
  expect(portal.services).toHaveLength(1)
  await expect(form).toHaveCount(0)
  await btn(page, 'Клиенты').press('Enter')
  await btn(page, 'Добавить клиента').press('Enter')
  await form
    .getByLabel('Пользователь')
    .selectOption({ label: 'София Клиент · customer@north.test · Заявитель' })
  await btn(form, 'Добавить').press('Enter')
  await expect(form).toHaveCount(0)
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const verify = await openCustomer(reader)
    await reader.getByRole('link', { name: portal.name, exact: true }).click()
    await expect(reader).toHaveURL(new RegExp(portalPath + '$'))
    await reader.getByRole('link', { name: portal.services[0]!.name, exact: true }).click()
    await reader.locator('.custom-fields .control').first().fill('Ошибка синхронизации')
    await reader.locator('.custom-fields .control').last().fill('Не работает обновление задач')
    await reader
      .getByLabel('Прикрепить файлы')
      .setInputFiles({ name: 'evidence.txt', mimeType: 'text/plain', buffer: Buffer.from('Details') })
    await expect(reader.getByText('Готов к отправке')).toBeVisible({ timeout: 20000 })
    await capture(reader, 'portal-form')
    await btn(reader, 'Проверить обращение').press('Enter')
    await expect(reader.getByText('Ошибка синхронизации', { exact: true })).toBeVisible()
    const created = reader.waitForResponse(
      (r) => r.url().endsWith('/portal/' + slug + '/requests') && r.request().method() === 'POST',
    )
    await btn(reader, 'Отправить обращение').press('Enter')
    const item = (await (await created).json()) as PortalRequest
    await expect(reader).toHaveURL(new RegExp(portalPath + '/requests/' + item.id + '$'))
    await expect(reader.getByRole('heading', { name: 'Ошибка синхронизации' })).toBeVisible()
    await expect(reader.getByText('Только участникам обращения', { exact: true })).toBeVisible()
    const download = reader.getByRole('link', { name: /Скачать файл · evidence.txt/ })
    await expect(download).toBeVisible()
    const file = await reader.request.get((await download.getAttribute('href'))!)
    expect(file.ok()).toBe(true)
    expect(await file.text()).toBe('Details')
    await capture(reader, 'portal-created')
    await page.bringToFront()
    await page.goto(path + '/queues')
    await page.getByRole('button', { name: new RegExp('Открыть обращение · ' + item.key) }).click()
    await expect(form.getByRole('radio', { name: 'Внутренняя заметка' })).toBeChecked()
    await form.getByLabel('Текст сообщения').fill('Диагностика только для команды')
    await form
      .getByLabel('Прикрепить файлы')
      .setInputFiles({ name: 'private.txt', mimeType: 'text/plain', buffer: Buffer.from('Internal') })
    await expect(form.getByText('Готов к отправке')).toBeVisible({ timeout: 20000 })
    await btn(form, 'Сохранить заметку').press('Enter')
    await expect(
      form.locator('.discussion').getByText('Диагностика только для команды', { exact: true }),
    ).toBeVisible()
    await capture(page, 'agent-card')
    await reader.bringToFront()
    const clientResponse = reader.waitForResponse(
      (r) => r.url().includes('/api/v1/') && r.url().endsWith('/portal/' + slug + '/requests/' + item.id),
    )
    await reader.reload()
    const refreshed = (await (await clientResponse).json()) as PortalRequest
    expect(JSON.stringify(refreshed)).not.toContain('private.txt')
    expect(refreshed.version).toBe(item.version)
    expect(JSON.stringify(refreshed)).not.toContain('Диагностика')
    await page.bringToFront()
    await form.getByRole('radio', { name: 'Ответ клиенту' }).check()
    await form.getByLabel('Текст сообщения').fill('Обновление снова работает')
    await form
      .getByLabel('Прикрепить файлы')
      .setInputFiles({ name: 'guide.txt', mimeType: 'text/plain', buffer: Buffer.from('Public') })
    await expect(form.getByText('Готов к отправке')).toBeVisible({ timeout: 20000 })
    await btn(form, 'Предпросмотр ответа').press('Enter')
    await expect(form.getByText('Обновление снова работает', { exact: true })).toBeVisible()
    await btn(form, 'Отправить клиенту').press('Enter')
    await expect(form.getByRole('radio', { name: 'Внутренняя заметка' })).toBeChecked()
    await reader.bringToFront()
    await reader.reload()
    await expect(reader.getByText('Обновление снова работает', { exact: true })).toBeVisible()
    await expect(reader.getByRole('link', { name: /Скачать файл · guide.txt/ })).toBeVisible()
    await expect(reader.getByText('Диагностика только для команды')).toHaveCount(0)
    await reader.bringToFront()
    const replyBody = reader.getByLabel('Ваш ответ')
    await expect(replyBody).toBeEditable({ timeout: 20000 })
    await replyBody.fill('Спасибо, всё получилось', { timeout: 20000 })
    await expect(replyBody).toHaveValue('Спасибо, всё получилось')
    const submit = btn(reader, 'Отправить ответ')
    await expect(submit).toBeEnabled()
    const [response] = await Promise.all([
      reader.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/requests/' + item.id + '/replies'),
        { timeout: 30000 },
      ),
      submit.press('Enter', { timeout: 20000 }),
    ])
    expect(response.ok()).toBe(true)
    const savedReply = (await response.json()) as PortalRequest
    expect(savedReply.replies.some((r) => r.mine && r.body === 'Спасибо, всё получилось')).toBe(true)
    await reader.bringToFront()
    await expect(
      reader.locator('.portal-reply').getByText('Спасибо, всё получилось', { exact: true }),
    ).toBeVisible({ timeout: 20000 })
    await reader.getByRole('link', { name: 'Мои обращения' }).press('Enter')
    await expect(reader.getByRole('link', { name: /Ошибка синхронизации/ })).toBeVisible()
    await capture(reader, 'portal-requests')
    await reader.goto(path + '/queues')
    await expect(reader.getByRole('heading', { name: 'Центр поддержки', exact: true })).toBeVisible()
    verify()
  } finally {
    await reader.close()
  }
})
