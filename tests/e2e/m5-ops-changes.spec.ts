import { test, expect } from '@playwright/test'
import type { OpsChange } from '../../packages/contracts/src/ops-changes.js'
import { wallInput } from '../../apps/web/src/ops-model.js'
import { signIn, origin } from './m1-api.js'
import { roster, btn, capture } from './m5-ops-helpers.js'

test('S2-06: изменение высокого риска, два голоса, проверка версии и результат запуска', async ({
  page,
  browser,
}) => {
  test.setTimeout(150000)
  const f = await roster(page, 'CHNG')
  const service = await f.create()
  const route = f.route + '?service=' + service.id + '&tab=changes'
  await page.goto(route, { waitUntil: 'domcontentloaded' })
  await btn(page, 'Новое изменение').click()
  const dialog = page.getByRole('dialog')
  const field = (label: string) => dialog.getByLabel(label, { exact: true })
  const artifact = 'orders:2.1.3'
  await field('Название изменения').fill('Новая версия сервиса оплаты')
  await field('Версия артефакта').fill(artifact)
  const local = (minutes: number) =>
    wallInput(new Date(Date.now() + minutes * 60000).toISOString(), f.me.user.timezone).slice(0, 16)
  await field('Начало окна').fill(local(-10))
  await field('Конец окна').fill(local(30))
  await field('План проверки').fill('Оформить контрольный заказ')
  await field('План отката').fill('Восстановить предыдущую версию')
  await field('Риск').selectOption('HIGH')
  await field('Согласующий').selectOption(f.ivan)
  await expect(btn(dialog, 'На согласование')).toBeDisabled()
  await expect(field('Второй согласующий').locator('option[value="' + f.ivan + '"]')).toBeDisabled()
  await field('Второй согласующий').selectOption(f.owner)
  await capture(page, 'change-review')
  const created = page.waitForResponse(
    (resp) => resp.url().endsWith('/ops/changes') && resp.request().method() === 'POST',
  )
  await btn(dialog, 'На согласование').click()
  const res = await created
  expect(res.status()).toBe(201)
  const row = (await res.json()) as OpsChange
  await expect(dialog.getByText('Согласовано 0/2', { exact: true })).toBeVisible()
  await expect(btn(dialog, 'Согласовать')).toHaveCount(0)
  const link = route + '&change=' + row.id
  const another = () => browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  const ivan = await another()
  try {
    await signIn(ivan, 'ivan@north.test')
    await ivan.goto(link, { waitUntil: 'domcontentloaded' })
    const review = ivan.getByRole('dialog')
    await review.getByLabel('Комментарий к решению', { exact: true }).fill('План отката проверен')
    await btn(review, 'Согласовать').click()
    await expect(review.getByText('Согласовано 1/2', { exact: true })).toBeVisible()
    await expect(btn(review, 'Начать выполнение')).toHaveCount(0)
  } finally {
    await ivan.close()
  }
  const owner = await another()
  try {
    const { call } = await signIn(owner, 'owner@north.test')
    const reserved = await call<OpsChange>('/ops/changes/' + row.id + '/approve', 'POST', {}, row.version + 1)
    expect(reserved.state).toBe('RESERVED')
  } finally {
    await owner.close()
  }
  await page.bringToFront()
  await page.goto(link, { waitUntil: 'domcontentloaded' })
  await expect(dialog.getByText('Окно зарезервировано', { exact: true })).toBeVisible()
  await expect(dialog.getByText('План отката проверен', { exact: true })).toBeVisible()
  await field('Версия артефакта').fill('orders:old')
  await btn(dialog, 'Проверить допуск').click()
  await expect(dialog.getByText('Согласована другая версия артефакта.')).toBeVisible()
  await expect(btn(dialog, 'Начать выполнение')).toBeDisabled()
  await field('Версия артефакта').fill(artifact)
  await btn(dialog, 'Проверить допуск').click()
  await expect(btn(dialog, 'Начать выполнение')).toBeEnabled()
  await capture(page, 'change-gate')
  await btn(dialog, 'Начать выполнение').click()
  await field('Результат выполнения').selectOption('VERIFIED')
  await field('Что проверили или как выполнили откат').fill('Контрольный заказ создан')
  await btn(dialog, 'Записать результат').click()
  await expect(dialog.getByText('Проверка пройдена', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Контрольный заказ создан', { exact: true })).toBeVisible()
  await dialog.getByText('История согласований').click()
  await expect(dialog.locator('details details summary')).toContainText('orders:2.1.3')
  await capture(page, 'change-outcome')
})
