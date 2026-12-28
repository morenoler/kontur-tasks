import { test, expect } from '@playwright/test'
import type { Page as Result } from '../../packages/contracts/src/client.js'
import type { ProjectDetail, Member, IssueDetail } from '../../packages/contracts/src/types.js'
import type { Idea } from '../../packages/contracts/src/ideas.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'
import { action, field, keyFor, product, stage } from './m6-discovery-helpers.js'

test('S4-02: настройка полей, ролей и решений, наблюдение участника без права редактирования', async ({
  page,
  browser,
}) => {
  test.setTimeout(105000)
  const f = await product(page, 'ROD')
  const people = await f.call<Result<Member>>('/members')
  const ivan = people.data.find((m) => m.email === 'ivan@north.test')!
  await f.call(
    f.base + '/members',
    'PUT',
    {
      members: [
        { user_id: f.me.user.id, role: 'project_admin' },
        { user_id: ivan.user_id, role: 'member' },
      ],
    },
    f.project.version,
  )
  await page.goto(f.path + '/list')
  await btn(page, 'Настройки идей').click()
  const dialog = page.getByRole('dialog')
  await btn(dialog, 'Добавить поле').click()
  await field(dialog, 'Ключ поля').fill('conversion')
  await field(dialog, 'Название').fill('Конверсия')
  await field(dialog, 'Формат').selectOption('NUMBER')
  await field(dialog, 'Участник').selectOption(ivan.user_id)
  await btn(dialog, 'Назначить роль').click()
  await expect(field(dialog, 'Разрешить создание идей')).not.toBeChecked()
  await capture(page, 'idea-settings')
  await action(page, btn(dialog, 'Сохранить'), 'PUT', f.base + '/discovery')
  await expect(dialog).toHaveCount(0)
  const problem = await f.idea('Неочевидный способ оплаты')
  const solution = await f.idea('Обновить экран оплаты')
  const path = f.path + '/list?idea=' + problem.id
  await page.goto(path)
  await btn(dialog, 'Редактировать идею').click()
  await field(dialog, 'Конверсия').fill('0')
  await action(page, btn(dialog, 'Сохранить'), 'PATCH', '/ideas/' + problem.id)
  await expect(dialog.getByText('Конверсия', { exact: true })).toBeVisible()
  expect((await f.call<Idea>('/ideas/' + problem.id)).fields.conversion).toBe(0)
  await btn(dialog, 'Проблемы и решения').click()
  await field(dialog, 'Выбрать решение').selectOption(solution.id)
  await action(page, btn(dialog, 'Связать'), 'POST', '/ideas/' + problem.id + '/links')
  await expect(btn(dialog, solution.title)).toBeVisible()
  await capture(page, 'idea-solutions')
  const other = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize(),
  })
  try {
    await signIn(other, 'ivan@north.test')
    await other.goto(path)
    const card = other.getByRole('dialog')
    await expect(card.getByRole('heading', { name: problem.title })).toBeVisible()
    for (const name of ['Создать идею', 'Настройки идей', 'Редактировать идею', 'Сохранить вид'])
      await expect(btn(other, name)).toHaveCount(0)
    await expect(field(card, 'Следующий этап')).toHaveCount(0)
    await btn(card, 'Обсуждение и история').click()
    await field(card, 'Вид записи').selectOption('OBSERVATION')
    const observation = 'Покупатели долго ищут кнопку'
    await field(card, 'Текст сообщения').fill(observation)
    await action(other, btn(card, 'Добавить'), 'POST', '/ideas/' + problem.id + '/notes')
    await expect(card.getByText(observation, { exact: true })).toBeVisible()
    await capture(other, 'idea-activity')
    await btn(dialog, 'Обсуждение и история').click()
    await expect(dialog.getByText(observation, { exact: true })).toBeVisible()
  } finally {
    await other.close()
  }
})

test('S4-01 S4-04: связать существующую задачу, создать новую, перейти к реализации и отдельно внести замер', async ({
  page,
}) => {
  test.setTimeout(105000)
  const f = await product(page, 'LNK')
  const project = await f.call<ProjectDetail>('/projects', 'POST', {
    key: keyFor('BLD'),
    name: 'Реализация',
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const type = project.types.find((t) => t.code === 'BUG')!
  const issue = await f.call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: type.id,
    summary: 'Проверить адрес',
    points: 3,
  })
  const idea = await f.idea('Умный ввод адреса')
  const root = '/ideas/' + idea.id
  await page.goto(f.path + '/list?idea=' + idea.id)
  const dialog = page.getByRole('dialog')
  await stage(page, dialog, idea.id, 'EVALUATING')
  await stage(page, dialog, idea.id, 'SELECTED')
  await field(dialog, 'Следующий этап').selectOption('DELIVERING')
  await action(page, btn(dialog, 'Сменить этап'), 'PATCH', root, 422)
  await expect(dialog.getByRole('alert')).toContainText('Сначала добавьте связанную работу')
  await btn(dialog, 'Реализация').click()
  await expect(dialog.locator('.idea-gauge')).toContainText('Недостаточно данных')
  await field(dialog, 'Ключ задачи').fill(issue.key.toLowerCase())
  await action(page, btn(dialog, 'Связать'), 'POST', root + '/deliveries', 201)
  await expect(dialog.getByRole('link', { name: /Проверить адрес/ })).toBeVisible()
  await btn(dialog, 'Создать задачу').click()
  await field(dialog, 'Целевой проект').selectOption(project.id)
  await field(dialog, 'Тип задачи').selectOption(type.id)
  await field(dialog, 'Название задачи').fill('Подобрать адрес')
  await field(dialog, 'Баллы').fill('5')
  await action(page, btn(dialog, 'Создать и связать'), 'POST', root + '/deliveries', 201)
  await expect(dialog.getByRole('link', { name: /Подобрать адрес/ })).toBeVisible()
  await field(dialog, 'Расчёт прогресса').selectOption('POINTS')
  await expect(dialog.locator('.idea-gauge')).toContainText('0%')
  await capture(page, 'idea-deliveries')
  await btn(dialog, 'Суть идеи').click()
  await stage(page, dialog, idea.id, 'DELIVERING')
  await field(dialog, 'Следующий этап').selectOption('MEASURED')
  await field(dialog, 'Фактическое значение').fill('78')
  await expect(btn(dialog, 'Сменить этап')).toBeDisabled()
  await field(dialog, 'Дата проверки').fill('2026-12-10T12:00')
  await action(page, btn(dialog, 'Сменить этап'), 'PATCH', root)
  await expect(dialog.locator('.idea-stage')).toHaveClass(/is-MEASURED/)
  await expect(dialog.getByText('78', { exact: true })).toBeVisible()
  await expect(field(dialog, 'Следующий этап')).toHaveCount(0)
  const measured = await f.call<Idea>(root)
  expect([measured.actual, measured.stage]).toEqual([78, 'MEASURED'])
  expect(measured.measured_at).toContain('2026-12-10')
  await capture(page, 'idea-measurement')
})
