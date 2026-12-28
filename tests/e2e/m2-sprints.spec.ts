import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { SprintRef, SprintDetail } from '../../packages/contracts/src/sprints.js'
import { signIn } from './m1-api.js'

const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
async function setup(page: Page, prefix: string) {
  const session = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Планирование ' + key,
    kind: 'SOFTWARE',
    template: 'SCRUM',
  })
  const create = (summary: string, points: number | null, extra = {}) =>
    session.call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
      summary,
      points,
      type_id: p.types.find((t) => t.level === 0)!.id,
      ...extra,
    })
  const view = '/t/north/p/' + key + '/board'
  const dialog = page.getByRole('dialog')
  const board = '/boards/' + p.board_id
  return { ...session, p, view, dialog, board, create }
}
async function capture(page: Page, name: string) {
  expect(
    await page.evaluate(() =>
      Math.max(
        ...[
          document.documentElement,
          ...document.querySelectorAll('dialog[open],.main-content,.page,.sprint-panel'),
        ].map((el) => el.scrollWidth - el.clientWidth),
      ),
    ),
  ).toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    animations: 'disabled',
    fullPage: true,
  })
}
test('T10 P2-01 P2-02 P2-03 P2-04 AC-P2-01 AC-P2-03: спринт из бэклога, старт и перенос остатка в новый спринт', async ({
  page,
}) => {
  const { view, call, create, dialog, board } = await setup(page, 'SPR')
  const a = await create('Прототип', 3)
  const b = await create('Тесты', 5)
  const c = await create('Инструкция', null)
  await page.goto(view)
  await button(page, 'Бэклог').click({ timeout: 5500 })
  await expect(page.locator('.board-card')).toHaveCount(3)
  await button(page, 'Запланировать спринт').click()
  await dialog.getByLabel('Название спринта').fill('Новая витрина')
  await dialog.getByLabel('Цель спринта').fill('Выпустить прототип')
  await button(dialog, 'Создать спринт').click()
  await expect(dialog).toHaveCount(0)
  const sprint = (await call<{ data: SprintRef[] }>(board + '/sprints')).data[0]!
  for (const item of [a, b, c]) {
    await button(page, 'Спринт · ' + item.key).click()
    await dialog.getByLabel('Куда перенести').selectOption(sprint.id)
    await button(dialog, 'Перенести').click()
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('[data-card-key="' + item.key + '"]')).toHaveCount(0)
  }
  await page.getByRole('combobox', { name: 'Выбор спринта' }).selectOption(sprint.id)
  await expect(page.locator('.board-card')).toHaveCount(3)
  await expect(page.locator('.sprint-summary')).toContainText('8 балл.')
  await expect(page.locator('.sprint-summary')).toContainText('Без оценки · 1')
  await capture(page, 'sprint-plan')
  await button(page, 'Начать спринт').click()
  await dialog.getByLabel('Начало').fill('2027-02-02T09:00')
  await dialog.getByLabel('Окончание').fill('2027-02-16T09:00')
  await button(dialog, 'Начать').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.sprint-summary')).toContainText('Активный')
  await button(page, 'Завершить спринт').click()
  await expect(dialog).toContainText('Прототип')
  await dialog.getByLabel('Остаток работ').selectOption('NEW')
  await dialog.getByLabel('Название спринта').fill('Доработка')
  await capture(page, 'sprint-complete')
  await button(dialog, 'Подтвердить завершение').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.sprint-summary')).toContainText('Доработка')
  const closed = await call<SprintDetail>('/sprints/' + sprint.id)
  expect(closed.state).toBe('CLOSED')
  expect(closed.volume.estimate).toBe(8)
  expect((await call<{ data: SprintRef[] }>(board + '/sprints')).data.length).toBe(2)
})

test('T10 P2-02 P2-03 P2-04: активный спринт, пересчёт после правки и возврат задач в бэклог', async ({
  page,
}) => {
  const { view, p, call, create, dialog } = await setup(page, 'ITR')
  const a = await create('Смета', 3, { flagged: true })
  const sub = await create('Строки', 2, { parent_id: a.id, type_id: p.types.find((t) => t.level === -1)!.id })
  const first = await call<SprintRef>('/sprints', 'POST', { board_id: p.board_id, name: 'Планы' })
  const s = '/sprints/' + first.id
  await call(s + '/members', 'PUT', { add_ids: [a.id] }, 1)
  await call(s + '/start', 'POST', { starts_at: '2027-02-01T09:00:00Z', ends_at: '2027-02-15T09:00:00Z' }, 2)
  await page.goto(view + '?sprint_id=' + first.id)
  await expect(page.locator('.board-card')).toHaveCount(2)
  await expect(button(page, 'Спринт · ' + sub.key)).toHaveCount(0)
  await expect(page.locator('.sprint-summary')).toContainText('3 балл.')
  await button(page, 'Изменить спринт').click()
  await expect(dialog.getByLabel('Название спринта')).toBeDisabled()
  await expect(dialog.getByLabel('Начало')).toBeDisabled()
  await dialog.getByLabel('Цель спринта').fill('Расчёт стоимости')
  await button(dialog, 'Сохранить').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.sprint-goal')).toContainText('Расчёт стоимости')
  await button(page, 'Завершить спринт').click()
  await expect(dialog.getByRole('alert')).toContainText('Сначала завершите')
  await expect(button(dialog, 'Подтвердить завершение')).toBeDisabled()
  await button(dialog, 'Отмена').click()
  await button(page, 'Спринт · ' + a.key).click()
  await dialog.getByLabel('Куда перенести').selectOption('BACKLOG')
  await button(dialog, 'Перенести').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.board-card')).toHaveCount(0)
  await button(page, 'Бэклог').click()
  await expect(page.locator('.board-card')).toHaveCount(2)
  const b = await create('Черновик', 5)
  const current = await call<SprintDetail>(s)
  await call(s + '/members', 'PUT', { add_ids: [b.id] }, current.version)
  await page.goto(view + '?sprint_id=' + first.id)
  await button(page, 'Завершить спринт').click()
  await expect(dialog).toContainText('Черновик')
  await call('/issues/' + b.id, 'PATCH', { points: 8 }, b.version)
  await button(dialog, 'Подтвердить завершение').click()
  await expect(dialog.getByRole('alert')).toContainText('Состав, оценки или даты изменились')
  await button(dialog, 'Пересчитать').click()
  await button(dialog, 'Подтвердить завершение').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.board-card')).toHaveCount(3)
  expect((await call<SprintDetail>(s)).volume.estimate).toBe(8)
})

test('T10 P5-01 P5-02 P5-03 AC-P5-01: график по спринту и детализация видимого остатка', async ({ page }) => {
  const { view, p, call, create, dialog } = await setup(page, 'RUN')
  const a = await create('Смета', 3),
    b = await create('Расходы', 5),
    c = await create('Доставка', 2)
  const first = await call<SprintRef>('/sprints', 'POST', { board_id: p.board_id, name: 'Готовность' })
  const s = '/sprints/' + first.id
  await call(s + '/members', 'PUT', { add_ids: [a.id, b.id] }, 1)
  await call(s + '/start', 'POST', { starts_at: '2027-02-01T09:00:00Z', ends_at: '2027-02-15T09:00:00Z' }, 2)
  let current = a
  for (const code of ['DOING', 'REVIEW', 'DONE']) {
    const path = '/issues/' + a.id + '/transitions'
    const tr = (await call<{ data: { id: string; to_status: { code: string } }[] }>(path)).data.find(
      (t) => t.to_status.code === code,
    )!
    current = await call<IssueDetail>(
      path,
      'POST',
      { transition_id: tr.id, fields: code === 'DONE' ? { resolution_id: p.resolutions[0]!.id } : {} },
      current.version,
    )
  }
  await call(s + '/members', 'PUT', { add_ids: [c.id] }, 3)
  await call('/issues/' + b.id, 'PATCH', { points: 8 }, b.version)
  await page.goto(view + '?sprint_id=' + first.id)
  await button(page, 'Отчёт по спринту').click({ timeout: 5500 })
  await expect(dialog.locator('.report-totals')).toContainText('13')
  await expect(dialog.locator('.report-totals')).toContainText('10')
  await button(dialog, 'Осталось · 2').click()
  await expect(dialog.getByRole('link', { name: new RegExp(b.key) })).toBeVisible()
  await expect(dialog.getByRole('link', { name: new RegExp(c.key) })).toBeVisible()
  await dialog.getByLabel('Вид отчёта').selectOption('BURNUP')
  await button(dialog, 'Рассчитать').click()
  await expect(dialog.getByRole('img', { name: 'Накопление объёма' })).toBeVisible()
  await capture(page, 'report-burnup')
  await dialog.getByLabel('Метки изменений').uncheck()
  await page.keyboard.press('Escape')
  await button(page, 'Отчёт по спринту').click()
  await expect(dialog.getByLabel('Метки изменений')).not.toBeChecked()
  await page.keyboard.press('Escape')
  await button(page, 'Отчёт по доске').click()
  await dialog.getByLabel('Вид отчёта').selectOption('VELOCITY')
  await button(dialog, 'Рассчитать').click()
  await expect(dialog.getByRole('img', { name: 'Скорость команды' })).toBeVisible()
  await expect(dialog.locator('.velocity-row')).toContainText('8')
  await capture(page, 'report-velocity')
})

test('W1-07 AC-W1-03: разделение баллов и времени из бэклога, клонирование с отдельными подзадачами', async ({
  page,
}) => {
  const { call, view, p, dialog, create } = await setup(page, 'PART')
  const source = await create('Собрать отчёт', 8, {
    original_seconds: 14400,
    remaining_seconds: 10800,
    description: 'Требования к проверке',
  })
  const child = await create('Проверить документ', null, {
    type_id: p.types.find((t) => t.level === -1)!.id,
    parent_id: source.id,
  })
  await page.goto(view + '?view=BACKLOG', { waitUntil: 'domcontentloaded' })
  await expect(button(page, 'Разделить · ' + child.key)).toHaveCount(0)
  await button(page, 'Разделить · ' + source.key).click()
  await dialog.getByLabel('Название новой задачи').fill('Дополнительная проверка')
  const points = dialog.getByLabel('Новая задача · Баллы')
  await points.fill('9')
  await expect(dialog.getByRole('alert')).toContainText('пределах исходной оценки')
  await expect(button(dialog, 'Разделить')).toBeDisabled()
  await points.fill('3')
  await dialog.getByLabel('Новая задача · Исходная оценка').fill('1ч')
  await dialog.getByLabel('Новая задача · Осталось').fill('90')
  await expect(dialog.locator('output')).toHaveText(['5', '3ч', '1ч 30м'])
  await capture(page, 'split-issue')
  const created = page.waitForResponse((r) => r.url().endsWith('/split') && r.request().method() === 'POST')
  await button(dialog, 'Разделить').press('Enter')
  const result = await created
  expect(result.status()).toBe(201)
  const next = (await result.json()).issue as IssueDetail
  expect(next).toMatchObject({ points: 3, original_seconds: 3600, remaining_seconds: 5400 })
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('[data-card-key="' + next.key + '"]')).toContainText(next.summary)
  const current = await call<IssueDetail>('/issues/' + source.id)
  expect(current).toMatchObject({ points: 5, remaining_seconds: 5400, original_seconds: 10800 })
  await page.goto('/t/north/i/' + source.key, { waitUntil: 'domcontentloaded' })
  await button(page, 'Клонировать').click()
  await dialog.getByLabel('Название новой задачи').fill('Отчёт за новый месяц')
  await dialog.getByLabel('Подзадачи', { exact: true }).check()
  await capture(page, 'clone-issue')
  await button(dialog, 'Клонировать').press('Enter')
  await expect(page.getByRole('heading', { name: 'Отчёт за новый месяц' })).toBeVisible()
  await expect(page.getByText('Требования к проверке', { exact: true })).toBeVisible()
  await expect(page.getByText(child.summary, { exact: true })).toBeVisible()
  await expect(page.getByText(child.key, { exact: true })).toHaveCount(0)
})
