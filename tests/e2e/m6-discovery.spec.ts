import { test, expect } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Idea } from '../../packages/contracts/src/ideas.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'
import { action, field, keyFor, product, stage } from './m6-discovery-helpers.js'

test('B2-02 S4-01 S4-02 S4-03 AC-S4-01: продуктовый шаблон, оценка RICE, голос, возврат из отклонения и общая матрица', async ({
  page,
}) => {
  test.setTimeout(100000)
  const { call } = await signIn(page)
  const key = keyFor('PRD')
  await page.goto('/t/north/projects')
  await btn(page.locator('.page-head'), 'Создать проект').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название проекта').fill('Покупки')
  await dialog.getByLabel('Ключ проекта').fill(key)
  await dialog.getByRole('radio', { name: /Продуктовый проект/ }).press('Space')
  await expect(dialog.getByLabel('Шаблон проекта')).toHaveValue('DISCOVERY')
  const created = await action(page, btn(dialog, 'Создать проект'), 'POST', '/projects', 201)
  const project = (await created.json()) as ProjectDetail
  await expect(page).toHaveURL(new RegExp('/discovery/' + key + '/list$'))
  await btn(page, 'Создать идею').press('Enter')
  await expect(field(dialog, 'Название идеи')).toBeFocused()
  for (const [label, value] of [
    ['Название идеи', 'Быстрый повтор заказа'],
    ['Проблема', 'Приходится заново вводить адрес'],
    ['Гипотеза', 'Запомним адрес доставки'],
    ['Ожидаемый эффект', 'Меньше ошибок'],
    ['Критерий измерения', 'Время оформления, секунд'],
    ['Целевое значение', '90'],
    ['Клиенты за квартал', '400'],
    ['Уверенность, %', '75'],
    ['Усилия, чел.-мес.', '3'],
  ] as const)
    await field(dialog, label).fill(value)
  await field(dialog, 'Эффект').selectOption('2')
  await capture(page, 'idea-editor')
  const idea = (await (
    await action(page, btn(dialog, 'Создать идею'), 'POST', '/projects/' + project.id + '/ideas', 201)
  ).json()) as Idea
  expect(idea.rice).toBe(200)
  await expect(dialog.getByRole('heading', { name: 'Быстрый повтор заказа' })).toBeVisible()
  await expect(dialog).toContainText('200,00')
  await action(
    page,
    dialog.getByRole('button', { name: /Поддержать идею/ }),
    'PUT',
    '/ideas/' + idea.id + '/vote',
  )
  await expect(dialog.getByRole('button', { name: /Снять голос.*1/ })).toBeEnabled()
  await field(dialog, 'Следующий этап').selectOption('REJECTED')
  await field(dialog, 'Причина отклонения').fill('Проверить хранение адреса')
  await action(page, btn(dialog, 'Сменить этап'), 'PATCH', '/ideas/' + idea.id)
  await expect(dialog.getByText(/Причина отклонения · Проверить/)).toBeVisible()
  await stage(page, dialog, idea.id, 'EVALUATING')
  await capture(page, 'idea-card')
  await btn(dialog, 'Закрыть').press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.idea-list')).toContainText('200,00')
  await capture(page, 'idea-list')
  await page.getByRole('link', { name: 'Матрица', exact: true }).press('Enter')
  await expect(page.getByRole('cell', { name: /Быстрый повтор заказа/ })).toHaveCount(1)
  await capture(page, 'idea-matrix')
  await btn(page, 'Сохранить вид').click()
  await field(dialog, 'Название вида').fill('Гипотезы на оценке')
  await field(dialog, 'Этап').selectOption('EVALUATING')
  await action(page, btn(dialog, 'Сохранить'), 'POST', '/discovery/views', 201)
  await expect(dialog).toHaveCount(0)
  await page.getByRole('link', { name: 'Доска этапов', exact: true }).click()
  await expect(page.locator('.idea-stages section').filter({ hasText: 'На оценке' })).toContainText(
    idea.title,
  )
  await capture(page, 'idea-stages')
  await btn(page, 'Гипотезы на оценке').click()
  await expect(page).toHaveURL(/\/matrix\?/)
  await expect(field(page, 'Этап')).toHaveValue('EVALUATING')
  await btn(page, 'Изменить вид · Гипотезы на оценке').click()
  await btn(dialog, 'Удалить вид').click()
  await expect(dialog).toContainText('Гипотезы на оценке')
  await btn(dialog, 'Отмена').click()
  await expect(field(dialog, 'Название вида')).toHaveValue('Гипотезы на оценке')
  await btn(dialog, 'Удалить вид').click()
  const deletion = page.waitForResponse(
    (r) => r.request().method() === 'DELETE' && r.url().includes('/discovery/views/'),
  )
  await btn(dialog, 'Подтвердить удаление').click()
  expect((await deletion).status()).toBe(204)
  await expect(btn(page, 'Гипотезы на оценке')).toHaveCount(0)
  await expect(page).not.toHaveURL(/shared=/)
  expect((await call<Idea>('/ideas/' + idea.id)).votes).toBe(1)
})

test('S4-03: шкала объединяет два разрешённых проекта, редактирование с конфликтом сохраняет чужое изменение', async ({
  page,
}) => {
  test.setTimeout(80000)
  const f = await product(page, 'TIM')
  const idea = await f.idea('Форма покупки')
  const second = await f.createProject(keyFor('SHR'))
  const config = await f.call<{ types: { id: string }[] }>('/projects/' + second.id + '/discovery')
  const { ideaBody } = await import('./m6-discovery-helpers.js')
  await f.call('/projects/' + second.id + '/ideas', 'POST', {
    ...ideaBody(config.types[0]!.id, f.me.user.id, 'Оформление подписки'),
    start_date: '2027-01-24',
  })
  await page.goto(f.path + '/timeline')
  await page.locator('summary').filter({ hasText: 'Другие продуктовые проекты' }).click()
  const extra = page.getByRole('checkbox', { name: new RegExp(second.key) })
  await extra.click()
  await expect(extra).toBeChecked()
  await expect(page).toHaveURL(new RegExp('projects=' + second.id))
  await expect(page.locator('.idea-period')).toHaveCount(2)
  await capture(page, 'idea-timeline')
  await page.getByRole('button', { name: /Форма покупки/ }).click()
  const dialog = page.getByRole('dialog')
  await btn(dialog, 'Редактировать идею').click()
  await field(dialog, 'Название идеи').fill('Проверка формы заказа')
  await f.call('/ideas/' + idea.id, 'PATCH', { problem: 'Нужен другой способ доставки' }, idea.version)
  await action(page, btn(dialog, 'Сохранить'), 'PATCH', '/ideas/' + idea.id, 412)
  await expect(dialog.getByRole('alert')).toContainText('Нужен другой способ доставки')
  await expect(field(dialog, 'Название идеи')).toHaveValue('Проверка формы заказа')
  await action(page, btn(dialog, 'Применить к новой версии'), 'PATCH', '/ideas/' + idea.id)
  await expect(dialog.getByRole('heading', { name: 'Проверка формы заказа' })).toBeVisible()
  await expect(dialog).toContainText('Нужен другой способ доставки')
})
