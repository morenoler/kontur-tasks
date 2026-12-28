import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { signWebhook } from '../../packages/adapters/src/integration-security.js'
import type { ChannelAck } from '../../packages/contracts/src/service-channels.js'
import type { ServiceReport } from '../../packages/contracts/src/service-knowledge.js'
import { desk, btn, capture } from './m5-service-helpers.js'

test('S1-02: администратор подключает канал, проверяет карантин и заменяет ключ подписи', async ({
  page,
  request,
}) => {
  test.setTimeout(120000)
  const { path, createPortal } = await desk(page, 'MAIL')
  await createPortal()
  await page.goto(path + '/service')
  await btn(page, 'Каналы').click()
  await btn(page, 'Новый канал').click()
  const modal = page.getByRole('dialog')
  await modal.getByLabel('Название канала').fill('Входящие письма')
  await modal.getByLabel('Источник').selectOption('EMAIL')
  await btn(modal, 'Создать').click()
  const saved = async () => {
    await expect(modal.getByRole('heading', { name: 'Сохраните секрет' })).toBeVisible()
    const secret = modal.getByLabel('Секрет подписи', { exact: true })
    await expect(secret).toHaveAttribute('type', 'password')
    const result = {
      key: await secret.inputValue(),
      url: await modal.getByLabel('Адрес для входящих событий', { exact: true }).inputValue(),
    }
    await modal.getByRole('checkbox').check()
    await btn(modal.locator('footer'), 'Закрыть').click()
    await expect(modal).toHaveCount(0)
    return result
  }
  const first = await saved()
  const deliver = (key: string) => {
    const at = Math.floor(Date.now() / 1000)
    const raw = JSON.stringify({
      external_event_id: randomUUID(),
      sender_email: 'new@north.test',
      sender_verified: true,
      subject: 'Доступ к приложению',
      body: 'Не проходит вход',
    })
    return request.post(first.url, {
      data: raw,
      headers: {
        'content-type': 'application/json',
        'x-signature': signWebhook(key, Buffer.from(raw), at),
        'x-timestamp': String(at),
      },
    })
  }
  const message = await deliver(first.key)
  expect(message.status()).toBe(202)
  const receipt = (await message.json()) as ChannelAck
  expect(receipt.state).toBe('QUARANTINED')
  await page.getByLabel('Состояние сообщения').selectOption('QUARANTINED')
  await expect(page.getByText('Доступ к приложению', { exact: true })).toBeVisible()
  await btn(page, 'Повторить обработку').click()
  await expect(page.getByText(/Попытки 2/)).toBeVisible()
  await capture(page, 'channel-quarantine')
  await btn(page, 'Заменить секрет').click()
  await btn(modal, 'Заменить секрет').click()
  const second = await saved()
  expect((await deliver(first.key)).status()).toBe(401)
  expect((await deliver(second.key)).status()).toBe(202)
  await btn(page.getByRole('article').filter({ hasText: 'Входящие письма' }).first(), 'Изменить').click()
  await modal.getByLabel('Принимать сообщения').uncheck()
  await btn(modal, 'Сохранить').click()
  await expect(modal).toHaveCount(0)
  expect((await deliver(second.key)).status()).toBe(403)
})

test('S1-09: черновик, публикация статьи, снятие с публикации и отчёты без ложных нулей', async ({
  page,
}) => {
  test.setTimeout(120000)
  const { path, createPortal } = await desk(page, 'LIB')
  await createPortal()
  await page.goto(path + '/service')
  await btn(page, 'База знаний').click()
  await btn(page, 'Новая статья').click()
  const modal = page.getByRole('dialog')
  await modal.getByLabel('Заголовок статьи').fill('Как изменить настройки профиля')
  await modal.getByLabel('Текст статьи').fill('Откройте настройки профиля и выберите язык интерфейса.')
  await capture(page, 'knowledge-draft')
  await btn(modal, 'Сохранить черновик').click()
  const card = page.getByRole('article').filter({ hasText: 'Как изменить настройки профиля' })
  await expect(card).toContainText('Черновик')
  await btn(card, 'Изменить').click()
  await btn(modal, 'Опубликовать').click()
  await expect(card).toContainText('Опубликовано')
  await capture(page, 'knowledge-published')
  await btn(card, 'Как изменить настройки профиля').click()
  await expect(modal).toContainText('Откройте настройки профиля')
  await btn(modal.locator('footer'), 'Закрыть').click()
  await btn(card, 'Снять с публикации').click()
  await btn(modal, 'Снять с публикации').click()
  await expect(modal).toHaveCount(0)
  await btn(page, 'База знаний').click()
  await expect(card).toContainText('Снято с публикации')
  await btn(page, 'Отчёты службы').click()
  await expect(page.getByRole('table', { name: 'По очередям' })).toBeVisible()
  await expect(page.locator('.svc-counts')).toContainText('Нет данных')
  await capture(page, 'service-metrics')
  await page.getByLabel('Группировка').selectOption('DATE')
  const updated = page.waitForResponse(
    (r) => r.url().includes('/reports?') && r.url().includes('group_by=DATE'),
  )
  await btn(page, 'Показать отчёт').click()
  const report = (await (await updated).json()) as ServiceReport
  expect(report.total.average_rating).toBeNull()
  await expect(page.getByRole('table', { name: 'По дням' })).toBeVisible()
  await page.getByLabel('С даты', { exact: true }).fill('2099-12-30')
  await expect(btn(page, 'Показать отчёт')).toBeDisabled()
})
