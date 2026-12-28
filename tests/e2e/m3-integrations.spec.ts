import { test, expect, type Locator, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Token, Connection } from '../../packages/contracts/src/integrations.js'
import { signIn } from './m1-api.js'
const btn = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
const base = '/t/north/admin/integrations'
const suffix = () => (test.info().project.name === 'mobile' ? 'M' : 'D')
async function fit(page: Page, name: string) {
  const valid = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open],main,.page')].every(
      (node) => node.scrollWidth <= node.clientWidth + 1,
    ),
  )
  expect(valid, 'У страницы нет горизонтальной прокрутки').toBe(true)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

async function receiveSecret(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Сохраните секрет' })
  const field = dialog.locator('input[type="password"]')
  await expect(field).toBeVisible()
  expect((await field.inputValue()).length >= 16, 'Секрет был выдан один раз').toBe(true)
  await dialog.getByRole('checkbox', { name: 'Я сохранил значение' }).press('Space')
  await btn(dialog, 'Закрыть').last().press('Enter')
  await expect(dialog).toHaveCount(0)
}

test('X2-01: токен в профиле с однократной выдачей секрета и подтверждением отзыва', async ({ page }) => {
  const { call } = await signIn(page)
  const name = 'Утренний отчёт ' + suffix()
  await page.goto('/t/north/profile')
  await page.getByRole('link', { name: 'Токены API' }).press('Enter')
  await btn(page, 'Создать токен').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название токена').fill(name)
  await dialog.getByLabel('Последний день действия').fill('2004-01-01')
  await expect(btn(dialog, 'Создать токен')).toBeDisabled()
  await dialog.getByLabel('Последний день действия').fill('2037-01-01')
  await dialog.getByRole('checkbox', { name: 'Чтение' }).press('Space')
  await expect(btn(dialog, 'Создать токен')).toBeDisabled()
  await dialog.getByRole('checkbox', { name: 'Чтение' }).press('Space')
  await btn(dialog, 'Создать токен').press('Enter')
  await receiveSecret(page)
  const row = page.getByRole('article').filter({ hasText: name })
  await expect(row).toContainText('Активен')
  const metadata = (await call<{ data: Token[] }>('/tokens')).data.find((t) => t.name === name)!
  expect('token' in metadata).toBe(false)
  expect(metadata.scopes).toEqual(['read'])
  await page.reload()
  await expect(row).toContainText(name)
  await expect(page.locator('input[type="password"]')).toHaveCount(0)
  await fit(page, 'tokens')
  await btn(row, 'Отозвать токен').press('Enter')
  await expect(dialog).toContainText(name)
  await btn(dialog, 'Отмена').press('Enter')
  await expect(row).toContainText('Активен')
  await btn(row, 'Отозвать токен').press('Enter')
  await btn(dialog, 'Отозвать токен').press('Enter')
  await expect(row).toContainText('Отозван')
})

test('X2-01 X2-03 X2-06: выбор проектов, просмотр состояния и отключение подключения', async ({ page }) => {
  const { call } = await signIn(page, 'owner@north.test')
  const name = 'События поставки ' + suffix()
  const key = 'HOOK' + suffix()
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Сборка ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  await page.goto(base)
  await btn(page, 'Добавить подключение').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название подключения').fill(name)
  await dialog.getByRole('combobox', { name: 'Сервис' }).selectOption('GITHUB')
  await dialog.getByLabel('Внешняя учётная запись').fill('factory-' + suffix())
  await dialog.getByRole('checkbox', { name: new RegExp(key) }).press('Space')
  const sends = dialog.getByRole('checkbox', { name: 'Отправка запросов' })
  await sends.press('Space')
  await dialog.getByLabel('Адрес получателя HTTPS').fill('http://invalid.example')
  await expect(btn(dialog, 'Добавить подключение')).toBeDisabled()
  await sends.press('Space')
  await fit(page, 'connection-form')
  await btn(dialog, 'Добавить подключение').press('Enter')
  await receiveSecret(page)
  const data = (await call<{ data: Connection[] }>('/connections')).data.find((c) => c.name === name)!
  expect(data.project_ids).toEqual([project.id])
  expect('access_token' in data || 'signing_secret' in data).toBe(false)
  const row = page.getByRole('article').filter({ hasText: name })
  await expect(row).toContainText('GitHub')
  const checked = page.waitForResponse((r) => r.url().endsWith('/connections/' + data.id + '/health'))
  await btn(row, 'Проверить состояние').press('Enter')
  expect((await checked).ok()).toBe(true)
  await btn(row, 'Отключить').press('Enter')
  await btn(dialog, 'Отключить').press('Enter')
  await expect(row).toContainText('Отключено')
  await expect(btn(row, 'Отключить')).toHaveCount(0)
})

test('X2-05 AC-X2-02: изолированное расширение отображает счётчик блокировок и удаляется после отзыва прав', async ({
  page,
}) => {
  const { call } = await signIn(page, 'owner@north.test')
  const key = 'EXT' + suffix()
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Зависимости ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const create = (summary: string) =>
    call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      summary,
      type_id: project.types.find((t) => t.code === 'TASK')!.id,
    })
  const first = await create('Добавить версию')
  const second = await create('Опубликовать версию')
  await call(
    '/issues/' + first.id + '/links',
    'POST',
    { target_id: second.id, kind: 'BLOCKS' },
    first.version,
  )
  await page.goto(base + '?tab=extensions')
  const dialog = page.getByRole('dialog')
  await btn(page, 'Установить').press('Enter')
  await expect(btn(dialog, 'Установить')).toBeDisabled()
  await expect(dialog).toContainText('issues.read')
  await dialog.getByRole('checkbox', { name: /Разрешаю установку/ }).press('Space')
  await btn(dialog, 'Установить').press('Enter')
  await expect(btn(page, 'Отключить расширение')).toBeVisible()
  const failed: string[] = []
  page.on('requestfailed', (req) => {
    const path = new URL(req.url()).pathname
    if (/^\/blockers\.(js|css)$/.test(path)) failed.push(path + ' ' + req.failure()?.errorText)
  })
  const url = '/t/north/i/' + second.key
  await page.goto(url)
  const frame = page.locator('iframe[title="Блокирующие задачи"]')
  await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  await expect(frame.contentFrame().locator('output')).toBeVisible()
  expect(failed).toEqual([])
  await expect(frame.contentFrame().locator('output')).toHaveText('1')
  await fit(page, 'blockers')
  await page.goto(base + '?tab=extensions')
  await btn(page, 'Отключить расширение').press('Enter')
  await btn(dialog, 'Отключить расширение').press('Enter')
  await expect(btn(page, 'Установить')).toBeVisible()
  const result = page.waitForResponse((r) => r.url().includes('/issues/' + second.id + '/extensions'))
  await page.goto(url)
  expect((await result).ok()).toBe(true)
  await expect(page.getByRole('heading', { name: second.summary })).toBeVisible()
  await expect(frame).toHaveCount(0)
})

test('X2-02 X2-06: создание и отзыв вебхука с просмотром журнала без внешней отправки', async ({ page }) => {
  const { call } = await signIn(page, 'owner@north.test')
  const name = 'Уведомления о выпусках ' + suffix()
  const key = 'WH' + suffix()
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const connection = await call<Connection>('/connections', 'POST', {
    provider: 'WEBHOOK',
    name,
    external_account: 'releases',
    project_ids: [project.id],
    scopes: ['send'],
    endpoint: 'https://hooks.example.org/events',
  })
  await page.goto(base + '?tab=webhooks')
  await btn(page, 'Создать вебхук').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox', { name: 'Подключение' }).selectOption(connection.id)
  await dialog.getByRole('checkbox', { name: 'Создание задачи' }).press('Space')
  await expect(btn(dialog, 'Создать вебхук')).toBeDisabled()
  await dialog.getByRole('checkbox', { name: 'Выход версии' }).press('Space')
  await btn(dialog, 'Создать вебхук').press('Enter')
  const row = page.getByRole('article').filter({ hasText: name })
  await expect(row).toContainText('Выход версии')
  await btn(row, 'Журнал доставок').press('Enter')
  await expect(dialog).toContainText('Событий пока не было')
  await page.keyboard.press('Escape')
  await btn(row, 'Отключить вебхук').press('Enter')
  await btn(dialog, 'Отключить вебхук').press('Enter')
  await expect(row).toContainText('Отключено')
  await expect(btn(row, 'Отключить вебхук')).toHaveCount(0)
})
