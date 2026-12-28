import { test, expect, type Page } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'

async function prepare(page: Page, prefix: string, template: 'SCRUM' | 'STANDARD') {
  const f = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await f.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Аналитика магазина ' + key,
    kind: 'SOFTWARE',
    template,
  })
  const add = (summary: string) =>
    f.call('/projects/' + project.id + '/issues', 'POST', {
      type_id: project.types.find((t) => t.level === 0)!.id,
      summary,
    })
  await add('Заказ в пункт выдачи')
  await add('Добраться до магазина')
  const url = '/t/north/p/' + key
  const tabs = page.getByRole('navigation', { name: 'Разделы проекта' })
  return { project, url, tabs, key }
}

test('B2-03 B2-04 P2-01: вкладки проекта · старая ссылка бэклога, доска и стартовый раздел', async ({
  page,
}) => {
  test.setTimeout(75000)
  const { project, url, tabs, key } = await prepare(page, 'NBG', 'SCRUM')
  const filter = new URLSearchParams({
    board_id: project.board_id,
    view: 'BACKLOG',
    group_by: 'VERSION',
    q: 'Заказ',
  })
  await page.goto(url + '/board?' + filter)
  const backlog = tabs.getByRole('link', { name: 'Бэклог', exact: true })
  await expect(backlog).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.board-card')).toHaveCount(1)
  await expect(page.locator('.board-card')).toContainText('пункт выдачи')
  expect(new URL(page.url()).pathname).toBe(url + '/backlog')
  expect(new URL(page.url()).searchParams.get('group_by')).toBe('VERSION')
  await capture(page, 'backlog-direct')
  await tabs.getByRole('link', { name: 'Доска', exact: true }).click()
  await expect(page.getByLabel('Поиск на доске')).toHaveValue('Заказ')
  expect(new URL(page.url()).searchParams.get('group_by')).toBeNull()
  expect(new URL(page.url()).searchParams.get('board_id')).toBe(project.board_id)
  await page.goBack()
  await expect(backlog).toHaveAttribute('aria-current', 'page')
  await page.reload()
  await expect(page.locator('.board-card')).toHaveCount(1)
  await page.goto(url + '/settings')
  await btn(page, 'Настроить вкладки').click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Начальная вкладка').selectOption('backlog')
  await btn(form, 'Выше · Бэклог').press('Enter')
  await btn(form, 'Сохранить').click()
  await expect(form).toHaveCount(0)
  await page.goto('/t/north/projects')
  await page.locator('.project-cards').getByRole('link', { name: project.name }).click()
  await expect(backlog).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.board-card')).toHaveCount(2)
  await page.keyboard.press('Control+k')
  const commands = page.getByRole('dialog', { name: 'Палитра команд' })
  const input = commands.getByRole('combobox')
  await input.fill('Отчёты ' + key)
  await expect(commands.getByRole('option')).toHaveCount(1)
  await input.press('Enter')
  await expect(page.locator('.report-result')).toBeVisible()
  await expect(tabs.getByRole('link', { name: 'Отчёты' })).toHaveAttribute('aria-current', 'page')
})

test('B2-03 P5-01 P5-06: вкладки проекта · расчёт по ссылке, история и сброс неверных параметров', async ({
  page,
}) => {
  test.setTimeout(75000)
  const { project, url, tabs } = await prepare(page, 'NRP', 'STANDARD')
  const reports = page.getByRole('region', { name: 'Отчёт по проекту' })
  const type = reports.getByRole('combobox', { name: 'Вид отчёта' })
  const query = reports.getByLabel('Фильтр JQL')
  const calls: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/reports/query')) calls.push(req.postDataJSON().source_id)
  })
  await page.goto(url + '/backlog')
  await expect(tabs.getByRole('link', { name: 'Бэклог' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Перейти на доску' })).toBeVisible()
  await tabs.getByRole('link', { name: 'Отчёты' }).click()
  await expect(type).toHaveValue('BURNUP')
  await expect(reports.locator('.report-result')).toBeVisible()
  await type.selectOption('QUEUE')
  await query.fill('summary ~ "Заказ"')
  const from = reports.getByLabel('Начало', { exact: true })
  const original = await from.inputValue()
  await from.fill('2000-01-01')
  await expect(btn(reports, 'Рассчитать')).toBeDisabled()
  await expect(reports.getByRole('alert')).toContainText('3660')
  await expect(query).toHaveValue('summary ~ "Заказ"')
  await from.fill(original)
  await btn(reports, 'Рассчитать').click()
  const result = reports.getByRole('heading', { name: 'Очередь и загрузка' })
  await expect(result).toBeVisible()
  await expect(reports.getByRole('button', { name: /Открытые · 1/ })).toBeVisible()
  await expect(reports.getByRole('group', { name: 'Результат расчёта' })).toBeFocused()
  await expect(reports.locator('.report-result > p time')).toHaveCount(2)
  const saved = page.url()
  const params = new URL(saved).searchParams
  expect(params.get('report')).toBe('QUEUE')
  expect(params.get('jql')).toBe('summary ~ "Заказ"')
  expect(params.has('source_id')).toBe(false)
  await capture(page, 'project-report')
  await page.goBack()
  await expect(type).toHaveValue('BURNUP')
  await page.goForward()
  await expect(result).toBeVisible()
  await page.reload()
  await expect(result).toBeVisible()
  await expect(query).toHaveValue('summary ~ "Заказ"')
  expect(page.url()).toEqual(saved)
  expect(calls).toEqual(Array(5).fill(project.id))
  await page.goto(url + '/reports?source_id=' + project.id + '&report=UNKNOWN')
  await expect(reports.getByRole('alert')).toContainText('неверные параметры')
  expect(calls).toHaveLength(5)
  await btn(reports, 'Сбросить параметры').click()
  await expect(type).toHaveValue('BURNUP')
  await expect(reports.locator('.report-result')).toBeVisible()
  await expect(type).toBeFocused()
  expect(new URL(page.url()).search).toBe('')
})

test('B2-03 B2-05: вкладки проекта · клавиатура и полный список на узком экране', async ({ page }) => {
  test.setTimeout(75000)
  const { url, tabs } = await prepare(page, 'NVS', 'SCRUM')
  const mobile = test.info().project.name === 'mobile'
  await page.setViewportSize(mobile ? { width: 320, height: 568 } : { width: 860, height: 720 })
  await page.goto(url + '/reports')
  const reports = tabs.getByRole('link', { name: 'Отчёты' })
  await expect(reports).toHaveAttribute('aria-current', 'page')
  const all = btn(page, 'Все разделы проекта')
  const dialog = page.getByRole('dialog', { name: 'Все разделы проекта' })
  await expect(all).toBeInViewport({ ratio: 0.99 })
  await expect(reports).toBeInViewport({ ratio: 0.99 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await reports.press('End')
  const settings = tabs.getByRole('link', { name: 'Настройки проекта' })
  await expect(settings).toBeFocused()
  await expect(settings).toBeInViewport({ ratio: 0.99 })
  await settings.press('Home')
  const first = tabs.getByRole('link').first()
  await expect(first).toBeFocused()
  await first.press('ArrowRight')
  await expect(tabs.getByRole('link').nth(1)).toBeFocused()
  const labels = await tabs.getByRole('link').allTextContents()
  await all.press('Enter')
  const current = dialog.getByRole('link', { name: 'Отчёты' })
  await expect(current).toBeFocused()
  await expect(current).toBeInViewport({ ratio: 0.95 })
  await expect(dialog.getByRole('link')).toHaveText(labels)
  await capture(page, 'all-sections')
  await current.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(all).toBeFocused()
  await all.press('Enter')
  await current.press('End')
  const choose = dialog.getByRole('link', { name: 'Настройки проекта' })
  await expect(choose).toBeFocused()
  await choose.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(settings).toHaveAttribute('aria-current', 'page')
  await expect(settings).toBeFocused()
  await expect(settings).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 2100, height: 1000 })
  await expect(all).toHaveCount(0)
  await expect(first).toBeInViewport({ ratio: 0.99 })
  await page.setViewportSize({ width: 360, height: 700 })
  await expect(all).toBeVisible()
  await expect(settings).toBeInViewport({ ratio: 0.99 })
})

test('B2-03 B2-05 P4-01: нажатие на крайнюю вкладку не сдвигает её до перехода', async ({ page }) => {
  const { tabs, url } = await prepare(page, 'NRL', 'STANDARD')
  await page.setViewportSize({ width: 360, height: 690 })
  await page.goto(url + '/summary')
  await expect(page.getByRole('button', { name: 'Все разделы проекта' })).toBeVisible()
  const releases = tabs.getByRole('link', { name: 'Версии', exact: true })
  await expect(releases).toBeVisible()
  const spot = await releases.evaluate(async (el) => {
    await document.fonts.ready
    const nav = el.parentElement!
    nav.scrollLeft += el.getBoundingClientRect().right - nav.getBoundingClientRect().right + 2
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  await page.mouse.move(spot.x, spot.y)
  await page.mouse.down()
  await expect.soft(releases).toBeVisible()
  const held = await releases.boundingBox()
  await page.mouse.up()
  expect.soft(held!.x + held!.width / 2).toBeCloseTo(spot.x, 0)
  await expect(page).toHaveURL(url + '/releases')
  await expect(page.getByRole('button', { name: 'Создать версию', exact: true })).toBeVisible()
})
