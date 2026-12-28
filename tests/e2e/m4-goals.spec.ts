import { test, expect } from '@playwright/test'
import type { Goal, Team } from '../../packages/contracts/src/goals.js'
import { origin, signIn } from './m1-api.js'
import { setup, capture, btn } from './m3-analytics-helpers.js'

test('X3-03 AC-X3-01: команда, цель, основной эпик, скрытые ссылки, публикация и подписка', async ({
  page,
  browser,
}) => {
  test.setTimeout(110_000)
  const { project, key, create, call } = await setup(page, 'OBJ')
  const epic = await create('Секретный эпик ' + key, {
    type_id: project.types.find((t) => t.level === 1)!.id,
    start_date: '2027-01-05',
    due_date: '2027-03-29',
    labels: ['доставка'],
  })
  const task = await create('Закрытая задача ' + key)
  const team = 'Разработка ' + key
  const name = 'Сократить ожидание ' + key
  const message = 'Сократили время доставки ' + key
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await signIn(reader, 'ivan@north.test')
    await page.goto('/t/north/teams')
    await btn(page, 'Создать команду').click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Название команды').fill(team)
    await form.getByRole('checkbox', { name: 'Иван', exact: true }).check()
    await form.getByLabel('Проект доски').selectOption(project.id)
    await form.getByLabel('Доска команды').selectOption(project.board_id!)
    await btn(form, 'Создать').click()
    await expect(page.getByRole('heading', { name: team, exact: true })).toBeVisible()
    const teamId = new URL(page.url()).pathname.split('/').at(-1)
    expect((await call<Team>('/teams/' + teamId)).board_id).toBe(project.board_id)
    await btn(page, 'Создать цель').click()
    await form.getByLabel('Название цели').fill(name)
    await expect(form.getByRole('combobox', { name: 'Команда', exact: true })).toHaveValue(teamId!)
    await form.getByLabel('Числовая шкала').check()
    await form.getByLabel('Единица измерения').fill('дни')
    await form.getByLabel('Исходное значение').fill('20')
    await form.getByLabel('Целевое значение').fill('10')
    await form.getByLabel('Текущее значение').fill('15')
    await btn(form, 'Создать').click()
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    const url = page.url()
    const goalPath = new URL(url).pathname.slice('/t/north'.length)
    await btn(page, 'Изменить связи').click()
    await form.getByLabel('Связать проект').selectOption(project.id)
    await btn(form, 'Добавить проект').click()
    for (const issue of [epic, task]) {
      await form.getByLabel('Ключ или название задачи').fill(issue.key)
      await btn(form, 'Добавить · ' + issue.key).click()
    }
    await form.getByLabel('Основной эпик').check()
    for (const label of ['Название из эпика', 'Даты из эпика', 'Метки из эпика'])
      await form.getByLabel(label).check()
    await btn(form, 'Сохранить').click()
    await expect(page.getByRole('heading', { name: epic.summary, exact: true })).toBeVisible()
    const goal = await call<Goal>(goalPath)
    expect(goal.links).toHaveLength(3)
    expect(goal.start_date).toBe('2027-01-05')
    expect(goal.labels).toContain('доставка')
    await btn(page, 'Изменить цель').click()
    await expect(form.getByLabel('Название цели')).toBeDisabled()
    await expect(form.getByLabel('Дата начала')).toBeDisabled()
    await btn(form, 'Отмена').click()
    await reader.goto(url)
    await expect(reader.getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(reader.getByRole('main')).not.toContainText(epic.summary)
    await expect(reader.getByRole('main')).not.toContainText(task.key)
    await expect(btn(reader, 'Изменить связи')).toHaveCount(0)
    await btn(reader, 'Подписаться').click()
    await expect(btn(reader, 'Отписаться')).toBeVisible()
    await btn(page, 'Опубликовать обновление').click()
    await form.getByLabel('Текст обновления').fill(message)
    await form.getByLabel('Текущее значение').fill('5')
    await form.getByLabel('Состояние').selectOption('DONE')
    await btn(form, 'Опубликовать').click()
    await expect(page.getByText(message, { exact: true })).toBeVisible()
    await expect(page.getByRole('progressbar', { name: 'Прогресс' })).toHaveAttribute('value', '100')
    await expect(page.getByText('150%', { exact: true })).toBeVisible()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await capture(page, 'goal-card')
    await reader.goto('/t/north/goal-updates')
    const notice = reader.getByRole('article').filter({ hasText: message })
    await expect(notice).toBeVisible()
    await expect(notice).not.toContainText(epic.key)
    await expect(notice).not.toContainText(task.summary)
    await btn(notice, 'Отметить прочитанным').click()
    await expect(btn(notice, 'Отметить непрочитанным')).toBeVisible()
    await reader.getByLabel('Только непрочитанные').check()
    await expect(notice).toHaveCount(0)
    await btn(page, 'Изменить связи').click()
    await btn(form, 'Убрать · ' + epic.key).click()
    await btn(form, 'Сохранить').click()
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    await btn(page, 'Изменить цель').click()
    await form.getByLabel('Целевое значение').fill('20')
    await btn(form, 'Сохранить').click()
    await expect(page.getByText('Исходное и целевое значения совпадают')).toBeVisible()
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await page.getByRole('main').getByRole('link', { name: team, exact: true }).click()
    await btn(page, 'Изменить команду').click()
    await form.getByRole('checkbox', { name: 'Иван', exact: true }).uncheck()
    await btn(form, 'Сохранить').click()
    await expect(form).toHaveCount(0)
    await reader.goto(url)
    await expect(reader.getByRole('alert')).toBeVisible()
    await expect(reader.getByRole('main')).not.toContainText(name)
  } finally {
    await reader.close()
  }
})
