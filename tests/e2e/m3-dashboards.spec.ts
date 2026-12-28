import { origin, signIn } from './m1-api.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { test, expect } from '@playwright/test'
import { btn, setup, capture } from './m3-analytics-helpers.js'
import type { Dashboard } from '../../packages/contracts/src/dashboards.js'

test('P5-07: создание панели и матрицы, сохранение раскладки, детализация и временный фильтр', async ({
  page,
}) => {
  const { key, project, create, call } = await setup(page, 'DSH')
  const issue = await create('Проверка сегмента')
  await create('Макет')
  await page.goto('/t/north/dashboards')
  await btn(page, 'Создать панель').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название панели').fill('Отдел ' + key)
  await btn(dialog, 'Создать панель').click()
  await expect(page.getByRole('heading', { name: 'Отдел ' + key, exact: true })).toBeVisible()
  await expect(page).toHaveURL(/\/dashboards\/[a-f0-9-]{36}$/)
  const id = page.url().split('/').pop()!
  const get = () => call<Dashboard>('/dashboards/' + id)
  await btn(page, 'Изменить раскладку').click()
  await btn(page, 'Добавить виджет').click()
  await dialog.getByLabel('Название виджета').fill('Статус и приоритет')
  await dialog.getByRole('combobox', { name: 'Виджет', exact: true }).selectOption('MATRIX')
  await dialog.getByRole('combobox', { name: 'Проект', exact: true }).selectOption(project.id)
  await dialog.getByRole('combobox', { name: 'Строки' }).selectOption('STATUS')
  await dialog.getByRole('combobox', { name: 'Столбцы' }).selectOption('PRIORITY')
  await btn(dialog, 'Добавить виджет').click()
  await btn(page, 'Добавить виджет').click()
  await dialog.getByLabel('Название виджета').fill('Всего задач')
  await dialog.getByRole('combobox', { name: 'Виджет', exact: true }).selectOption('NUMBER')
  await dialog.getByRole('combobox', { name: 'Проект', exact: true }).selectOption(project.id)
  await btn(dialog, 'Добавить виджет').click()
  expect((await get()).widgets).toHaveLength(0)
  const count = page.getByRole('article', { name: 'Всего задач' })
  await btn(count, 'Переместить выше').click()
  await btn(page, 'Сохранить раскладку').click()
  await expect(btn(page, 'Изменить раскладку')).toBeVisible()
  const first = (await get()).widgets[0]!
  expect('title' in first && first.title).toBe('Всего задач')
  const matrix = page.getByRole('article', { name: 'Статус и приоритет' })
  await expect(matrix.getByRole('table')).toContainText('2')
  await capture(page, 'dashboard')
  await matrix.getByRole('table').getByRole('button').first().click()
  await expect(dialog.getByRole('link', { name: new RegExp(issue.key) })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByLabel('Временный фильтр JQL').fill('issue = ' + issue.key)
  await btn(page, 'Применить фильтр').click()
  await expect(matrix.getByRole('table')).toContainText('1')
  await page.reload()
  await expect(matrix.getByRole('table')).toContainText('2')
  await btn(page, 'Копировать панель').click()
  await dialog.getByLabel('Название панели').fill('Копия ' + key)
  await btn(dialog, 'Копировать панель').click()
  await expect(page.getByRole('heading', { name: 'Копия ' + key, exact: true })).toBeVisible()
  await btn(page, 'Удалить панель').click()
  await btn(dialog, 'Удалить панель').click()
  await expect(page.getByRole('link', { name: 'Отдел ' + key })).toBeVisible()
})

test('P5-07 AC-P5-04: владелец видит семь задач, читатель пять, отзыв доступа закрывает детализацию и скрывает метаданные виджета', async ({
  page,
  browser,
}) => {
  const { call, project, key, me, create } = await setup(page, 'DSA')
  const other = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const reader = await signIn(other, 'ivan@north.test')
    const projectPath = '/projects/' + project.id
    const admin = { user_id: me.user.id, role: 'project_admin' }
    await call(
      projectPath + '/members',
      'PUT',
      { members: [admin, { user_id: reader.me.user.id, role: 'viewer' }] },
      project.version,
    )
    const level = await call<{ id: string }>(projectPath + '/security-levels', 'POST', {
      name: 'Дирекция',
      members: [{ role: 'project_admin' }],
    })
    for (let i = 1; i <= 5; i++) await create('Общая задача ' + i)
    for (let i = 1; i <= 2; i++) await create('Закрытая задача ' + i, { security_level_id: level.id })
    const title = 'Показатели дирекции ' + key
    const d = await call<Dashboard>('/dashboards', 'POST', {
      name: 'Доска отдела ' + key,
      project_id: null,
      visibility: 'PRIVATE',
      widgets: [
        {
          title,
          type: 'PIE',
          source_type: 'PROJECT',
          source_id: project.id,
          metric: 'COUNT',
          group_fields: ['STATUS'],
          period: 'ALL',
          days: 30,
          width: 6,
          height: 2,
        },
      ],
    })
    const url = '/t/north/dashboards/' + d.id
    await page.goto(url)
    await expect(page.getByRole('article', { name: title })).toContainText('Задач · 7')
    await btn(page, 'Название и доступ').click()
    const config = page.getByRole('dialog')
    await config.getByRole('combobox', { name: 'Доступ', exact: true }).selectOption('SHARED')
    await config.getByRole('combobox', { name: 'Выберите участника' }).selectOption(reader.me.user.id)
    await btn(config, 'Добавить участника').click()
    await btn(config, 'Сохранить').click()
    await expect(config).toHaveCount(0)
    await other.goto(url)
    const widget = other.getByRole('article', { name: title })
    await expect(widget).toContainText('Задач · 5')
    await expect(btn(other, 'Изменить раскладку')).toHaveCount(0)
    await widget.locator('.analytics-categories button').first().click()
    const details = other.getByRole('dialog')
    await expect(details.getByRole('link')).toHaveCount(5)
    await expect(details).not.toContainText('Закрытая задача')
    const current = await call<ProjectDetail>(projectPath)
    await call(projectPath + '/members', 'PUT', { members: [admin] }, current.version)
    await expect(details).toHaveCount(0, { timeout: 15000 })
    await expect(other.getByText('Виджет недоступен', { exact: true })).toBeVisible()
    await expect(other.getByRole('main')).not.toContainText(title)
    await expect(other.getByRole('main')).not.toContainText('Общая задача')
  } finally {
    await other.close()
  }
})

test('P5-07: стартовая панель проекта, лента, линия и таблица, сохранение размеров и конфликт версий', async ({
  page,
}) => {
  const { call, root, key, create } = await setup(page, 'DSV')
  const issue = await create('Оформить выпуск')
  await page.goto(root + '/summary')
  await page.getByRole('link', { name: 'Панель проекта' }).click()
  await expect(page.locator('.dashboard-grid article')).toHaveCount(3)
  await expect(page.locator('.dashboard-widget-bottom')).toHaveCount(3)
  await capture(page, 'default-dashboard')
  await expect(page).toHaveURL(/\/dashboards\/[a-f0-9-]{36}$/)
  const path = '/dashboards/' + page.url().split('/').pop()!
  const data = await call<Dashboard>(path)
  expect(data.is_default).toBe(true)
  const source = data.widgets[0]!
  if ('restricted' in source) throw Error('Missing source')
  const { id, ...rest } = source
  expect(id).toBeTruthy()
  const widgets = ['ACTIVITY', 'LINE', 'TABLE'].map((type) => ({
    ...rest,
    title: type + ' ' + key,
    type,
    group_fields: type === 'LINE' ? ['CREATED'] : [],
    width: 4,
    height: 2,
    overdue: false,
  }))
  const changed = await call<Dashboard>(path, 'PUT', { widgets }, data.version)
  await page.reload()
  await expect(page.getByRole('article', { name: 'TABLE ' + key })).toContainText(issue.key)
  await expect(page.getByRole('article', { name: 'ACTIVITY ' + key })).toContainText(issue.key)
  await expect(page.locator('.analytics-line')).toBeVisible()
  await btn(page, 'Изменить раскладку').click()
  const line = page.getByRole('article', { name: 'LINE ' + key })
  await btn(line, 'Настроить виджет').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Ширина').selectOption('8')
  await dialog.getByLabel('Высота').selectOption('3')
  await btn(dialog, 'Готово').click()
  await btn(page, 'Сохранить раскладку').click()
  await expect(btn(page, 'Изменить раскладку')).toBeVisible()
  const saved = await call<Dashboard>(path)
  expect(saved.version).toBeGreaterThan(changed.version)
  expect(saved.widgets[1]).toMatchObject({ width: 8, height: 3 })
  await btn(page, 'Изменить раскладку').click()
  await btn(line, 'Переместить выше').click()
  await call(path, 'PUT', { name: 'Итоги ' + key }, saved.version)
  const submit = btn(page, 'Сохранить раскладку')
  if (await submit.isVisible()) await submit.click()
  await expect(page.getByRole('alert')).toContainText('Раскладка изменилась')
  await btn(page, 'Загрузить актуальную версию').click()
  await expect(page.getByRole('heading', { name: 'Итоги ' + key })).toBeVisible()
})
