import { test, expect, type Locator, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Component } from '../../packages/contracts/src/components.js'
import { signIn } from './m1-api.js'
const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
async function setup(page: Page, code: string) {
  const session = await signIn(page)
  const key = code + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Продукт ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  return { ...session, p, base: '/projects/' + p.id, view: '/t/north/p/' + key }
}

test('B2-05 Q2-04: загрузка компонентов не сдвигает кнопку доступа во время нажатия', async ({ page }) => {
  const { base, call, view } = await setup(page, 'SHIFT')
  for (const name of ['Платежи', 'Склад', 'Доставка']) {
    await call(base + '/components', 'POST', { name })
  }
  let resume!: () => void
  const pending = new Promise<void>((resolve) => {
    resume = resolve
  })
  const matches = (url: URL) => url.pathname.endsWith(base + '/components')
  await page.route(matches, async (route) => {
    await pending
    await route.continue()
  })
  const query = page.waitForRequest((request) => matches(new URL(request.url())))
  await page.goto(view + '/settings', { waitUntil: 'domcontentloaded' })
  await query
  const manage = button(page, 'Управлять доступом')
  await manage.hover()
  await page.mouse.down()
  resume()
  await expect(page.getByRole('region', { name: 'Компоненты проекта' })).toContainText('Доставка')
  await page.mouse.up()
  await expect(page.getByRole('dialog', { name: 'Управлять доступом' })).toBeVisible()
})

test('W1-09: настройка компонентов, отключение и назначение по умолчанию', async ({ page }) => {
  const { base, call, view, me } = await setup(page, 'CMP')
  await page.goto(view + '/settings')
  const section = page.getByRole('region', { name: 'Компоненты проекта' })
  await button(section, 'Добавить компонент').click({ timeout: 4500 })
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название компонента').fill('Платежи')
  await dialog.getByLabel('Ответственный').selectOption(me.user.id)
  await dialog.getByLabel('Назначать задачи автоматически').check()
  await button(dialog, 'Сохранить').click()
  const row = section.getByRole('listitem').filter({ hasText: 'Платежи' })
  await expect(row).toContainText(me.user.name)
  await button(row, 'Изменить компонент').click()
  await dialog.getByLabel('Активен').uncheck()
  await button(dialog, 'Сохранить').click()
  await expect(row).toContainText('Отключён')
  await button(section, 'Настроить назначение').click()
  await dialog.getByLabel('Исполнитель по умолчанию').selectOption(me.user.id)
  await button(dialog, 'Сохранить').click()
  await expect(dialog).toHaveCount(0)
  expect((await call<ProjectDetail>(base)).default_assignee_id).toBe(me.user.id)
  const response = await call<IssueDetail>(base + '/issues', 'POST', {
    summary: 'Сверить тарифы',
    type_id: (await call<ProjectDetail>(base)).types[0]!.id,
  })
  expect(response.assignee_id).toBe(me.user.id)
})

test('W1-09: порядок компонентов, метки и явный отказ от автоматического назначения', async ({ page }) => {
  const { base, call, view, me, p } = await setup(page, 'TAG')
  const first = await call<Component>(base + '/components', 'POST', {
    name: 'Касса',
    lead_id: me.user.id,
    auto_assign: true,
  })
  const second = await call<Component>(base + '/components', 'POST', { name: 'Платежи' })
  await page.goto(view + '/summary')
  await expect(page.getByRole('heading', { name: p.name, exact: true })).toBeVisible()
  await button(page.locator('.topbar-tools'), 'Создать задачу').press('Enter')
  const form = page.getByRole('dialog', { name: /^(Создать|Изменить) задачу$/ })
  await form.getByLabel('Название', { exact: true }).fill('Подготовить отчёт')
  const tag = form.getByLabel('Метки', { exact: true })
  await tag.fill('Срочно', { timeout: 4500 })
  await tag.press('Enter')
  await tag.fill('срочно')
  await tag.press('Enter')
  await expect(form.getByRole('alert')).toContainText('Такая метка уже есть')
  await tag.fill('Март')
  await tag.press('Enter')
  const select = form.getByLabel('Добавить компонент', { exact: true })
  await select.selectOption(second.id)
  await select.selectOption(first.id)
  await button(form, 'Выше · Касса').click()
  await form.locator('select[name="assignee_id"]').selectOption('')
  await button(form, 'Создать задачу').click()
  await expect(page.getByRole('heading', { name: 'Подготовить отчёт', exact: true })).toBeVisible()
  const group = page.getByRole('region', { name: 'Метки и компоненты' })
  await expect(group).toContainText('Срочно')
  await expect(group).toContainText('Касса')
  const detail = await call<IssueDetail>('/issues/by-key/' + p.key + '-1')
  expect(detail.assignee_id).toBeNull()
  expect(detail.components.map((c) => c.id)).toEqual([first.id, second.id])
  await button(page, 'Изменить задачу').click()
  await button(form, 'Убрать · Касса').click()
  await button(form, 'Убрать · Срочно').click()
  await button(form, 'Сохранить').click()
  await expect(form).toHaveCount(0)
  await expect(group).not.toContainText('Срочно')
  await expect(group).toContainText('Март')
  await expect(group).not.toContainText('Касса')
  await expect(group).toContainText('Платежи')
  await group.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('tags.png'), fullPage: true })
})

test('W1-09 A3-04: конфликт меток сохраняет черновик и позволяет явно подтвердить исправление', async ({
  page,
}) => {
  const { p, call, base } = await setup(page, 'TAGC')
  const issue = await call<IssueDetail>(base + '/issues', 'POST', {
    summary: 'Спорные метки',
    type_id: p.types[0]!.id,
    labels: ['Изначально'],
  })
  await page.goto('/t/north/i/' + issue.key)
  await button(page, 'Изменить задачу').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Метки', { exact: true }).fill('Моя')
  await call('/issues/' + issue.id, 'PATCH', { labels: ['Коллега'] }, 1)
  const confirm = button(dialog, 'Применить к новой версии')
  if (!(await confirm.isVisible()))
    await button(dialog, 'Сохранить')
      .click({ timeout: 2500 })
      .catch(async (reason) => {
        if (!(await confirm.isVisible())) throw reason
      })
  const alert = dialog.getByRole('alert')
  await expect(alert).toContainText('Коллега')
  await expect(alert).toContainText('Моя')
  await confirm.click()
  await expect(dialog).toHaveCount(0)
  const tags = page.getByRole('region', { name: 'Метки и компоненты' })
  await expect(tags).toContainText('Моя')
  await expect(tags).not.toContainText('Коллега')
})
