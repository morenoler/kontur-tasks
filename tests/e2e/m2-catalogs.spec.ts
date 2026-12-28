import { expect, test } from '@playwright/test'
import { signIn } from './m1-api.js'

test('B3-06: администратор добавляет, переименовывает, скрывает и находит приоритет', async ({ page }) => {
  const { call } = await signIn(page)
  const code = test.info().project.name === 'mobile' ? 'VIP_M' : 'VIP_D'
  const key = code.replace('_', '')
  const project = await call<{ id: string }>('/projects', 'POST', {
    key,
    name: 'Условия ' + key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  await page.goto('/t/north/home')
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.getByRole('option', { name: 'Справочники' }).click()
  await expect(page.getByRole('heading', { name: 'Справочники' })).toBeVisible()
  const screen = page.locator('.catalog-page')
  // The first list request can still be pending when the user saves a new entry.
  // A successful save must be able to refresh the list without waiting for that old read.
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  const priorities = (url: URL) => url.pathname.endsWith('/catalogs/priorities')
  await page.route(
    priorities,
    async (route) => {
      await pending
      await route.continue()
    },
    { times: 1 },
  )
  const firstRead = page.waitForRequest((request) => priorities(new URL(request.url())))
  await screen.getByRole('combobox', { name: 'Справочник', exact: true }).selectOption('priorities')
  await firstRead
  await screen.getByRole('button', { name: 'Добавить значение' }).click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('Код', { exact: true }).fill(code)
  await editor.getByLabel('Название на русском').fill('Важный партнёр')
  await editor.getByLabel('Название на английском').fill('Key partner')
  await editor.getByRole('button', { name: 'Сохранить' }).press('Enter')
  try {
    await expect(editor).toHaveCount(0)
  } finally {
    resume()
  }
  const entry = screen.getByRole('listitem').filter({ hasText: code })
  await expect(entry).toContainText('Важный партнёр')
  await entry.getByRole('button', { name: /Изменить/ }).click()
  await expect(editor.getByLabel('Код', { exact: true })).toBeDisabled()
  await editor.getByLabel('Название на русском').fill('Приоритет партнёра')
  await editor.getByLabel('Значение активно').uncheck()
  await editor.getByRole('button', { name: 'Сохранить' }).press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(entry).toHaveCount(0)
  await screen.getByRole('combobox', { name: 'Активность', exact: true }).selectOption('false')
  await expect(entry).toContainText('Приоритет партнёра')
  await expect(entry).toContainText('Задач · 0')
  await screen.getByRole('combobox', { name: 'Проект', exact: true }).selectOption(project.id)
  await expect(entry).toBeVisible()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1)
})
