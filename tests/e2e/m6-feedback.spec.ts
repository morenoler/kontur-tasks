import { test, expect, type Page, type Locator } from '@playwright/test'
import type { Member } from '../../packages/contracts/src/types.js'
import type { Page as Result } from '../../packages/contracts/src/client.js'
import type { FeedbackReceipt } from '../../packages/contracts/src/feedback.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'
import { action, field, product } from './m6-discovery-helpers.js'

const quote = 'Удобнее оформить заказ повторно'
const customer = 'Оксана Горина'
const company = 'Маяк и партнёры'
async function environment(page: Page, prefix: string) {
  const f = await product(page, prefix)
  const people = await f.call<Result<Member>>('/members')
  const ivan = people.data.find((p) => p.email === 'ivan@north.test')!
  await f.call(
    f.base + '/members',
    'PUT',
    {
      members: [
        { user_id: f.me.user.id, role: 'project_admin' },
        { user_id: ivan.user_id, role: 'viewer' },
      ],
    },
    f.project.version,
  )
  return { ...f, ivan: ivan.user_id, inbox: f.base + '/feedback', href: f.path + '/feedback' }
}
async function register(page: Page, dialog: Locator, base: string, reader: string) {
  await btn(page, 'Добавить источник').click()
  await field(dialog, 'Название источника').fill('Интервью')
  await action(page, btn(dialog, 'Зарегистрировать'), 'POST', base + '/sources', 201)
  for (const [label, value] of [
    ['Внешний ключ', 'case-16'],
    ['Автор отзыва', customer],
    ['Идентификатор клиента', 'user12'],
    ['Организация клиента', company],
    ['Идентификатор организации', 'org7'],
    ['Текст отзыва', '💬 ' + quote + '!'],
    ['Дата отзыва', '2026-11-04T13:00'],
  ] as const)
    await field(dialog, label).fill(value)
  await field(dialog, 'Добавить читателя').selectOption(reader)
  await btn(dialog, 'Добавить читателя').click()
  await btn(dialog, 'Проверить аудиторию').click()
  await expect(dialog).toContainText('Иван')
  await expect(dialog).toContainText('До подтверждения')
  await capture(page, 'feedback-import')
  const result = await action(page, btn(dialog, 'Импортировать отзыв'), 'POST', base + '/items', 201)
  const item = (await result.json()) as FeedbackReceipt
  await expect(dialog.getByText('Закрыт', { exact: true })).toBeVisible()
  return item
}

test('S4-05 AC-S4-03: импорт, проверка аудитории и закрытие отзыва у действующего читателя', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const f = await environment(page, 'RDR')
  await page.goto(f.path + '/list')
  await page.getByRole('link', { name: 'Отзывы и сигналы', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const item = await register(page, dialog, f.inbox, f.ivan)
  const other = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize(),
  })
  try {
    const who = await signIn(other, 'ivan@north.test')
    const source = '/feedback/items/' + item.id
    await other.goto(f.href)
    await expect(other.getByText('Нет доступных отзывов')).toBeVisible()
    await expect(btn(other, 'Добавить источник')).toHaveCount(0)
    expect((await other.request.get(who.root + source)).status()).toBe(404)
    await btn(dialog, 'Аудитория').click()
    await btn(dialog, 'Подтвердить аудиторию').click()
    await expect(dialog).toContainText('Новая аудитория · 2')
    await capture(page, 'feedback-approval')
    await action(page, btn(dialog, 'Подтвердить'), 'PUT', source + '/audience')
    await expect(dialog).toHaveCount(0)
    await expect(other.getByRole('button', { name: new RegExp(customer) })).toBeVisible({ timeout: 20000 })
    const view = other.getByRole('dialog')
    await other.getByRole('button', { name: new RegExp(customer) }).click()
    await expect(view).toContainText(quote)
    await expect(btn(view, 'Аудитория')).toHaveCount(0)
    await capture(other, 'feedback-reader')
    await page.getByRole('button', { name: new RegExp(customer) }).click()
    await btn(dialog, 'Аудитория').click()
    await btn(dialog, 'Закрыть доступ').click()
    await expect(dialog).toContainText('Новая аудитория · 1')
    await action(page, btn(dialog, 'Подтвердить'), 'PUT', source + '/audience')
    await expect(dialog).toHaveCount(0)
    await expect(other.locator('body')).not.toContainText(customer, { timeout: 20000 })
    await expect(other.locator('body')).not.toContainText(quote)
    expect((await other.request.get(who.root + source)).status()).toBe(404)
    await capture(other, 'feedback-revoked')
  } finally {
    await other.close()
  }
})
