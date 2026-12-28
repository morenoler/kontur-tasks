import { test, expect } from '@playwright/test'
import { signIn } from './m1-api.js'
import { checkAccessibility } from './accessibility.js'

test('Q1-01 X2-01 X2-02: без получателей вебхуков остаются входящие подключения и локальные расширения', async ({
  page,
}) => {
  const f = await signIn(page, 'owner@north.test')
  const url = '/t/north/admin/integrations'
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const setup = page.getByRole('complementary', { name: 'Настройка подключений' })
  const { capabilities } = await f.call<{
    capabilities: { secret_storage: boolean; webhook_destinations: boolean }
  }>('/connections')
  expect(capabilities).toMatchObject({ secret_storage: true, webhook_destinations: false })
  await page.goto(url)
  await expect(setup).toContainText('INTEGRATION_ALLOWED_HOSTS')
  await expect(button('Добавить подключение')).toBeEnabled()
  await checkAccessibility(page)
  await page.screenshot({
    path: test.info().outputPath('connection-setup.png'),
    fullPage: true,
    animations: 'disabled',
  })
  const refresh = button('Проверить снова')
  await expect(refresh).toBeEnabled()
  const response = page.waitForResponse(
    (r) => r.url().includes('/connections?limit=100') && r.request().method() === 'GET',
  )
  await refresh.press('Enter')
  expect((await response).status()).toBe(200)
  await expect(refresh).toBeEnabled()
  await expect(refresh).toBeFocused()
  await button('Добавить подключение').press('Enter')
  const dialog = page.getByRole('dialog')
  const provider = dialog.getByRole('combobox', { name: 'Сервис' })
  const send = dialog.getByRole('checkbox', { name: 'Отправка запросов' })
  await expect(dialog).toBeVisible()
  await expect(send).toHaveCount(0)
  await provider.selectOption('SLACK')
  await send.press('Space')
  await expect(send).toBeChecked()
  await provider.selectOption('GITHUB')
  await expect(send).toHaveCount(0)
  await expect(dialog.getByLabel('Адрес получателя HTTPS')).toHaveCount(0)
  await provider.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('link', { name: 'Вебхуки', exact: true }).press('Enter')
  await expect(setup).toBeVisible()
  await expect(button('Создать вебхук')).toHaveCount(0)
  await page.getByRole('link', { name: 'Расширения', exact: true }).press('Enter')
  await expect(setup).toBeVisible()
  await expect(button('Подключить отчёт')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Установить/ })).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('B2-05 Q1-01: ошибка обновления настроек не стирает черновик подключения', async ({ page }) => {
  await signIn(page, 'owner@north.test')
  await page.goto('/t/north/admin/integrations')
  const refresh = page.getByRole('button', { name: 'Проверить снова', exact: true })
  await expect(refresh).toBeEnabled()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const pattern = /\/connections\?limit=100$/
  await page.route(
    pattern,
    async (route) => {
      await pending
      await route.abort('failed')
    },
    { times: 1 },
  )
  const dialog = page.getByRole('dialog')
  const input = dialog.getByLabel('Название подключения')
  const title = 'Группа уведомлений'
  try {
    const request = page.waitForRequest(pattern)
    await refresh.press('Enter')
    await request
    await page.getByRole('button', { name: 'Добавить подключение', exact: true }).press('Enter')
    await input.fill(title)
    await dialog.getByLabel('Внешняя учётная запись').fill('release-group')
  } finally {
    release()
  }
  const retry = dialog.getByRole('button', { name: 'Повторить', exact: true })
  await expect(retry).toBeVisible()
  await expect(input).toHaveValue(title)
  const success = page.waitForResponse(pattern)
  await retry.press('Enter')
  expect((await success).ok()).toBe(true)
  await expect(retry).toHaveCount(0)
  await expect(input).toHaveValue(title)
  await expect(dialog.getByLabel('Внешняя учётная запись')).toHaveValue('release-group')
  await input.press('Escape')
  await expect(dialog).toHaveCount(0)
})
