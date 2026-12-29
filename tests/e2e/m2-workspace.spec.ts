import { expect, test } from '@playwright/test'
import { addDays, localDay } from '../../apps/web/src/view-dates.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { checkPage } from './accessibility.js'
import { signIn } from './m1-api.js'

test('B2-04 Q1-08: календарь на главной, фильтр по дню и возврат к назначениям', async ({ page }) => {
  const { call, me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'DYSM' : 'DYSD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Фильтр по дате ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const today = localDay(me.user.timezone)
  const tomorrow = addDays(today, 1)
  const add = (summary: string, due_date: string) => call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types.find(type => type.level === 0)!.id,
    assignee_id: me.user.id,
    summary,
    due_date,
  })
  const first = await add('Проверить отправку заказа', today)
  const second = await add('Передать материалы клиенту', tomorrow)
  await page.goto('/t/north/home')
  const work = page.locator('.home-work')
  const filter = work.getByRole('button', { name: 'По сроку' })
  const calendar = page.getByRole('region', { name: 'Календарь сроков' })
  const current = calendar.locator('[aria-current="date"]')
  const next = calendar.locator('[data-day="' + tomorrow + '"]')
  await expect(work).toContainText(first.key)
  await expect(work).toContainText(second.key)
  await expect(calendar.locator('[data-day][tabindex="0"]')).toHaveCount(1)
  await filter.press('Enter')
  await work.getByRole('button', { name: 'Выбрать дату' }).press('Enter')
  await expect(current).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(next).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(url => url.searchParams.get('due') === tomorrow)
  await expect(work).toContainText(second.key)
  await expect(work).not.toContainText(first.key)
  await page.reload()
  await expect(next).toHaveAttribute('aria-pressed', 'true')
  await expect(work).toContainText(second.key)
  await checkPage(page)
  await work.getByRole('button', { name: 'Сбросить дату' }).press('Enter')
  await expect(work.getByRole('button', { name: /Назначены мне/ })).toBeFocused()
  await expect(work).toContainText(first.key)
  await filter.press('Enter')
  await work.getByRole('button', { name: 'На сегодня' }).press('Enter')
  await expect(current).toHaveAttribute('aria-pressed', 'true')
  await expect(work).toContainText(first.key)
  await expect(work).not.toContainText(second.key)
})

test('B2-04 Q1-08: компактное меню, вид каталога и навигация настроек', async ({ page }) => {
  const { call } = await signIn(page)
  const mobile = test.info().project.name === 'mobile'
  const key = mobile ? 'NVWM' : 'NVWD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Настройки представления ' + key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const main = page.getByRole('main')
  await page.goto('/t/north/projects?q=' + key)
  if (!mobile) await page.getByRole('button', { name: 'Свернуть меню' }).click()
  const layout = main.getByRole('group', { name: 'Вид каталога проектов' })
  const grid = layout.getByRole('button', { name: 'Проекты карточками' })
  await grid.press('Enter')
  await expect(grid).toHaveAttribute('aria-pressed', 'true')
  await page.reload()
  await expect(grid).toHaveAttribute('aria-pressed', 'true')
  await expect(main.getByRole('link', { name: project.name, exact: true })).toBeVisible()
  if (!mobile) await page.getByRole('button', { name: 'Развернуть меню' }).click()
  await layout.getByRole('button', { name: 'Проекты списком' }).click()
  await checkPage(page)
  await page.goto('/t/north/p/' + key + '/settings')
  const index = main.getByRole('navigation', { name: 'Настройки проекта' })
  if (mobile) {
    const select = index.getByRole('combobox')
    await select.focus()
    await select.selectOption('process')
    await expect(select).toBeFocused()
    await expect(select).toHaveValue('process')
    await select.press('Tab')
  } else {
    const workflow = index.getByRole('button', { name: 'Рабочий процесс' })
    await workflow.press('Enter')
    await expect(workflow).toHaveAttribute('aria-current', 'location')
  }
  const process = main.locator('[data-setting="process"]')
  await expect(process).toBeFocused()
  await expect(process.getByRole('heading', { level: 2 })).toBeInViewport()
  await checkPage(page)
})
