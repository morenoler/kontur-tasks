import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail, Member } from '../../packages/contracts/src/types.js'
import type { ViewRecord } from '../../packages/contracts/src/views.js'
import { signIn, origin } from './m1-api.js'

const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
const menu = (page: Page | Locator, name: string) => page.getByRole('combobox', { name, exact: true })
async function setup(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const mobile = test.info().project.name === 'mobile'
  const key = prefix + (mobile ? 'M' : 'D')
  const p = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'План проекта ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const route = '/projects/' + p.id
  const pagePath = '/t/north/p/' + key + '/'
  const add = (summary: string, extra = {}) =>
    call<IssueDetail>(route + '/issues', 'POST', {
      type_id: p.types.find((r) => r.level === 0)!.id,
      summary,
      ...extra,
    })
  const visit = (name: string) => page.goto(pagePath + name, { waitUntil: 'domcontentloaded' })
  const width = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(
      1,
    )
  return { call, me, mobile, p, key, route, add, visit, width }
}
test('W3-02 AC-W3-02: календарь, две даты через границу месяца, настройка срока и независимая связь на шкале', async ({
  page,
}) => {
  const { add, route, call, mobile, visit, width } = await setup(page, 'CLN')
  const task = await add('Согласовать договор', { start_date: '2027-01-30', due_date: '2027-02-02' })
  const after = await add('Подписать акт', { start_date: '2027-02-06', due_date: '2027-02-09' })
  const free = await add('Передать документы')
  await call('/issues/' + task.id + '/links', 'POST', { target_id: after.id, kind: 'BLOCKS' }, 1)
  await call(route + '/releases', 'POST', { name: 'Выпуск А', target_date: '2027-02-04' })
  await visit('timeline')
  const date = page.getByLabel('Перейти к дате')
  await date.fill('2027-02-02')
  const bar = page.locator('[data-issue="' + task.key + '"]')
  await expect(bar).toHaveAttribute('data-start', '2027-01-30')
  await expect(page.locator('.date-relations')).toContainText(after.key)
  await expect(page.locator('.project-tab-timeline')).toBeInViewport({ ratio: 0.9 })
  await expect(page.locator('[data-day="2027-02-02"]')).toBeInViewport({ ratio: 0.9 })
  async function dragToDay(control: Locator, day: string) {
    await control.scrollIntoViewIfNeeded()
    await expect(control).toBeEnabled()
    await control.hover()
    const dest = page.locator('[data-day="' + day + '"]')
    await expect(dest).toBeInViewport({ ratio: 0.95 })
    const area = (await dest.boundingBox())!
    await page.mouse.down()
    await page.mouse.move(area.x + area.width / 2, area.y + 12, { steps: 12 })
    await page.mouse.up()
  }
  const move = bar.locator('.strip-body')
  if (!mobile) {
    await move.scrollIntoViewIfNeeded()
    const box = (await move.boundingBox())!
    const dx = (await page.locator('.timeline-header [data-day]').first().boundingBox())!.width
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx * 2, y, { steps: 8 })
    await page.mouse.up()
  } else {
    await move.click()
    await button(page, 'На день вперёд').click()
    await button(page, 'На день вперёд').click()
    await button(page, 'Сохранить даты').click()
  }
  await expect(bar).toHaveAttribute('data-start', '2027-02-01')
  await expect(bar).toHaveAttribute('data-end', '2027-02-04')
  await expect(page.locator('[data-issue="' + after.key + '"]')).toHaveAttribute('data-start', '2027-02-06')
  await width()
  await page.screenshot({ path: test.info().outputPath('timeline.png'), animations: 'disabled' })
  if (!mobile) {
    const latter = page.locator('[data-issue="' + after.key + '"]')
    await dragToDay(latter.locator('.date-grip').last(), '2027-02-10')
    await expect(latter).toHaveAttribute('data-end', '2027-02-10')
    await dragToDay(latter.locator('.date-grip').first(), '2027-02-07')
    await expect(latter).toHaveAttribute('data-start', '2027-02-07')
    await expect(bar).toHaveAttribute('data-end', '2027-02-04')
  }
  await visit('calendar')
  await date.fill('2027-02-02')
  await expect(bar.first()).toHaveAttribute('data-start', '2027-02-01')
  await expect(bar.first()).toHaveAttribute('data-end', '2027-02-04')
  await page.getByRole('checkbox', { name: 'Версии' }).check()
  await expect(page.locator('.layer-RELEASE')).toContainText('Выпуск А')
  const unscheduled = button(page, 'Назначить срок · ' + free.key + ' · ' + free.summary)
  if (mobile) {
    await unscheduled.click()
    await page.getByRole('dialog').getByLabel('Срок', { exact: true }).fill('2027-02-12')
    await button(page, 'Сохранить даты').click()
  } else {
    await dragToDay(unscheduled, '2027-02-12')
  }
  await expect(page.locator('[data-issue="' + free.key + '"]')).toHaveAttribute('data-end', '2027-02-12')
  await width()
  await page.screenshot({ path: test.info().outputPath('calendar.png'), animations: 'disabled' })
  const current = await call<IssueDetail>('/issues/' + task.id)
  expect(current.start_date).toBe('2027-02-01')
  expect(current.due_date).toBe('2027-02-04')
  expect((await call<IssueDetail>('/issues/' + free.id)).start_date).toBeNull()
})
test('W3-02 AC-W3-02: общий вид, личная копия, сводка без скрытой задачи и переход из показателя', async ({
  page,
  browser,
}) => {
  const { me, route, call, p, visit, add, mobile, key, width } = await setup(page, 'VWS')
  const team = await call<{ data: Member[] }>('/members')
  const ivan = team.data.find((r) => r.email === 'ivan@north.test')!
  await call(
    route + '/members',
    'PUT',
    {
      members: [
        { user_id: me.user.id, role: 'project_admin' },
        { user_id: ivan.user_id, role: 'viewer' },
      ],
    },
    p.version,
  )
  const level = await call<{ id: string }>(route + '/security-levels', 'POST', {
    name: 'Финансы',
    members: [{ role: 'project_admin' }],
  })
  const visible = await add('Запрос покупателя')
  const hidden = await add('Закрытая работа', { security_level_id: level.id })
  await visit('list')
  await button(page, 'Сохранить вид').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название представления').fill('Договоры')
  await menu(dialog, 'Доступ к виду').selectOption('PROJECT')
  await menu(dialog, 'Группировка').selectOption('CATEGORY')
  await menu(dialog, 'Сортировка').selectOption('DUE')
  await button(dialog, 'Сохранить вид').click()
  await expect(page.locator('.saved-table')).toContainText(hidden.summary)
  await expect(page.locator('.view-group')).toHaveCount(1)
  const shared = new URL(page.url()).searchParams.get('view_id')!
  const other = await browser.newPage({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: mobile && process.env.KONTUR_BROWSER !== 'firefox',
    hasTouch: mobile,
  })
  try {
    await signIn(other, 'ivan@north.test')
    const url = '/t/north/p/' + key + '/'
    await other.goto(url + 'list?view_id=' + shared, { waitUntil: 'domcontentloaded' })
    await expect(other.locator('.saved-table')).toContainText(visible.summary)
    await expect(other.locator('.saved-table')).not.toContainText(hidden.summary)
    await button(other, 'Настроить вид').click()
    await other.getByLabel('Название представления').fill('Мои договоры')
    await button(other, 'Сохранить личную копию').click()
    await expect(other).not.toHaveURL(new RegExp(shared))
    await expect(menu(other, 'Представление')).toContainText('Мои договоры')
    expect((await call<ViewRecord>('/views/' + shared)).name).toBe('Договоры')
    await other.goto(url + 'summary', { waitUntil: 'domcontentloaded' })
    const report = other.locator('.view-overview')
    await expect(report).toContainText(visible.summary)
    await expect(report).not.toContainText(hidden.summary)
    await expect(report.locator('.metric-CATEGORY strong')).toHaveText('1')
    await other.screenshot({ path: test.info().outputPath('summary.png'), animations: 'disabled' })
    await report.locator('.metric-CATEGORY').click()
    await expect(other.getByRole('dialog')).toContainText(visible.summary)
    await expect(other.getByRole('dialog')).not.toContainText(hidden.summary)
    await width()
  } finally {
    await other.close()
  }
})
