import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { BoardView } from '../../packages/contracts/src/boards.js'
import { signIn } from './m1-api.js'

const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
const mobile = () => test.info().project.name === 'mobile'
const card = (page: Page, key: string) => page.locator('[data-card-key="' + key + '"]')
async function capture(page: Page, name: string) {
  await page.evaluate(async () => document.fonts.ready.then(() => true))
  expect(
    await page.evaluate(() =>
      Math.max(
        ...[document.documentElement, ...document.querySelectorAll('dialog[open],.main-content,.page')].map(
          (el) => el.scrollWidth - el.clientWidth,
        ),
      ),
    ),
  ).toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    animations: 'disabled',
    fullPage: true,
  })
}
async function setup(page: Page, prefix: string) {
  const session = await signIn(page)
  const key = prefix + (mobile() ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Сборка ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const create = (summary: string, mine = false) =>
    session.call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
      type_id: p.types.find((type) => type.level === 0)!.id,
      summary,
      assignee_id: mine ? session.me.user.id : null,
    })
  const view = '/t/north/p/' + key + '/board'
  const dialog = page.getByRole('dialog')
  return { ...session, p, view, dialog, create }
}

test('T10 P1-03 AC-P1-02 P1-05: быстрая выборка, WIP, бэклог и оценка на дополнительной доске', async ({
  page,
}) => {
  const { call, p, view, dialog, create } = await setup(page, 'WIP')
  const a = await create('Срочно · прототип', true)
  await create('Срочно · обзор')
  await create('План')
  await create('Встреча')
  await page.goto(view)
  await button(page, 'Создать доску').click({ timeout: 5500 })
  await dialog.getByLabel('Название доски').fill('Релиз магазина')
  await dialog.getByLabel('Тип доски').selectOption('KANBAN')
  await dialog.getByLabel('Отдельный бэклог').check()
  await dialog.getByLabel('Максимум WIP 1').fill('3')
  await dialog.getByLabel('Дорожки').selectOption('ASSIGNEE')
  await dialog.getByLabel('Цвет карточек').selectOption('PRIORITY')
  await dialog.getByLabel('Баллы', { exact: true }).check()
  for (const [index, name, query] of [
    [1, 'Срочно', 'summary ~ "срочно"'],
    [2, 'Моё', 'assignee = currentUser()'],
  ] as const) {
    await button(dialog, 'Добавить фильтр').click()
    await dialog.getByLabel('Фильтр ' + index, { exact: true }).fill(name)
    await dialog.getByLabel('Запрос фильтра ' + index).fill(query)
  }
  await capture(page, 'board-config')
  await button(dialog, 'Сохранить доску').click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Срочно').click()
  await expect(page.locator('.board-card')).toHaveCount(2)
  const col = page.locator('.board-column').first()
  await expect(col.locator('.column-count')).toHaveText('2 / 4')
  await expect(col.getByRole('status')).toContainText('WIP 4')
  await expect(col.getByRole('heading', { name: 'Прочее' })).toBeVisible()
  await capture(page, 'board-filters')
  await button(page, 'Отчёт по доске').click()
  await expect(dialog.getByText(/История текущей выборки/)).toBeVisible()
  await expect(button(dialog, 'Осталось · 4')).toBeVisible()
  await dialog.getByLabel('Применить быстрые фильтры').check()
  await dialog.getByLabel('Вид отчёта').selectOption('BURNDOWN')
  await dialog.getByLabel('Единица').selectOption('COUNT')
  await button(dialog, 'Рассчитать').click()
  await expect(button(dialog, 'Осталось · 2')).toBeVisible()
  await expect(dialog.getByRole('img', { name: 'Сгорание задач' })).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page, 'Моё').click()
  await expect(page.locator('.board-card')).toHaveCount(1)
  await page.reload()
  await expect(card(page, a.key)).toBeVisible()
  await button(page, 'Порядок · ' + a.key).click()
  await button(page, 'В бэклог').click()
  await expect(page.locator('.board-card')).toHaveCount(0)
  await expect(col.getByRole('status')).toHaveCount(0)
  await button(page, 'Бэклог').click()
  await expect(card(page, a.key)).toBeVisible()
  await button(page, 'Оценка · ' + a.key).click()
  await dialog.getByLabel('Баллы').fill('4,5')
  await dialog.getByLabel('Исходная оценка').fill('2ч 15м')
  await button(dialog, 'Сохранить').click()
  await expect(dialog).toHaveCount(0)
  await expect(card(page, a.key)).toContainText('4,5')
  const issue = await call<IssueDetail>('/issues/' + a.id)
  expect(issue.status_id).toBe(a.status_id)
  expect(issue.original_seconds).toBe(8100)
  expect(issue.points).toBe(4.5)
  const release = await call<{ id: string }>('/projects/' + p.id + '/releases', 'POST', { name: 'Сентябрь' })
  await call(
    '/issues/' + a.id + '/releases',
    'PUT',
    { fix_ids: [release.id], affects_ids: [] },
    issue.version,
  )
  await page.getByLabel('Дорожки', { exact: true }).selectOption('VERSION')
  await expect(page.getByRole('heading', { name: 'Сентябрь' })).toBeVisible()
  await expect(card(page, a.key)).toHaveCount(1)
  await button(page, 'Порядок · ' + a.key).click()
  await button(page, 'На доску').click()
  await expect(page.locator('.board-card')).toHaveCount(0)
  await page.getByRole('combobox', { name: 'Выбор доски' }).selectOption(p.board_id)
  await expect(page.locator('.board-card')).toHaveCount(4)
})

test('T10 P1-04 AC-P1-03: перестановка с клавиатуры и мышью не меняет приоритет и статус', async ({
  page,
}) => {
  const { view, call, create, p } = await setup(page, 'RANK')
  const a = await create('Смета')
  const b = await create('Связь')
  const c = await create('Сборка')
  await page.goto(view)
  const order = page.locator('.board-card .issue-key')
  await button(page, 'Порядок · ' + c.key).press('Enter', { timeout: 5500 })
  await button(page, 'Выше').press('Enter')
  await expect(order).toHaveText([a.key, c.key, b.key])
  if (!mobile()) {
    const first = await card(page, a.key).boundingBox()
    const last = await card(page, b.key).boundingBox()
    if (!first || !last) throw new Error('Нужны видимые карточки')
    await page.mouse.move(last.x + 30, last.y + 26)
    await page.mouse.down()
    await page.mouse.move(first.x + 30, first.y + 12, { steps: 18 })
    await page.mouse.up()
    await expect(order).toHaveText([b.key, a.key, c.key])
  }
  await page.reload()
  await expect(order).toHaveText(mobile() ? [a.key, c.key, b.key] : [b.key, a.key, c.key])
  const changed = await call<BoardView>('/boards/' + p.board_id)
  expect(
    changed.columns[0]!.data.every((i) => i.status_id === a.status_id && i.priority_id === a.priority_id),
  ).toBe(true)
  await button(page, 'Настроить доску').click()
  await dialogName(page).fill('Очередь согласований')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Колонка · ' + a.status.name).selectOption('')
  await button(dialog, 'Сохранить доску').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.board-card')).toHaveCount(0)
  await expect(page.getByText('Без колонки · ' + a.status.name)).toBeVisible()
})
const dialogName = (page: Page) => page.getByRole('dialog').getByLabel('Название доски')

test('T10 P1-03 P1-04: источник по фильтру, дорожки по запросу и сохранение черновика при конфликте', async ({
  page,
}) => {
  const { view, p, create, call, dialog } = await setup(page, 'LANE')
  const a = await create('Упаковка · контроль')
  const b = await create('Упаковка · печать')
  await create('Пропустить')
  const filter = await call<{ id: string }>('/filters', 'POST', {
    name: 'Материалы ' + p.key,
    columns: ['issue', 'summary'],
    jql: 'project = ' + p.key + ' AND summary ~ "Упаковка"',
  })
  await page.goto(view)
  await button(page, 'Создать доску').click()
  await dialogName(page).fill('Материалы')
  await dialog.getByLabel('Источник задач').selectOption(filter.id)
  await dialog.getByLabel('Дорожки').selectOption('QUERY')
  await button(dialog, 'Добавить дорожку').click()
  await dialog.getByLabel('Дорожка 1', { exact: true }).fill('На проверку')
  await dialog.getByLabel('Запрос дорожки 1').fill('summary ~ "контроль"')
  await button(dialog, 'Сохранить доску').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.board-card')).toHaveCount(2)
  await expect(page.getByRole('heading', { name: 'На проверку' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Прочее' })).toBeVisible()
  const id = new URL(page.url()).searchParams.get('board_id')
  const url = '/boards/' + id
  const board = await call<BoardView>(url)
  expect(board.filter_id).toBe(filter.id)
  await button(page, 'Настроить доску').click()
  await dialogName(page).fill('Локальные настройки')
  await call(
    url + '/rank',
    'PUT',
    { issue_id: b.id, before_issue_id: a.id, in_backlog: false },
    board.version,
  )
  const submit = button(dialog, 'Сохранить доску')
  await submit.evaluate((el: HTMLButtonElement) => el.click())
  await expect(dialog.getByRole('alert')).toContainText('Доска изменилась')
  await expect(dialogName(page)).toHaveValue('Локальные настройки')
  await expect(submit).toBeDisabled()
  await button(dialog, 'Загрузить вместо черновика').click()
  await expect(dialogName(page)).toHaveValue('Материалы')
  await expect(submit).toBeEnabled()
  await dialogName(page).fill('Проверка')
  await submit.click()
  await expect(dialog).toHaveCount(0)
  expect((await call<BoardView>(url)).name).toBe('Проверка')
})
