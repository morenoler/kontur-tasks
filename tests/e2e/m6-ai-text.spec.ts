import { test, expect } from '@playwright/test'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { setup, configure, btn, action, openMode, generate } from './m6-ai-helpers.js'
import { capture } from './m3-analytics-helpers.js'

test('X4-02 X4-03 AC-X4-01: обработка выделения в редакторе, вставка только выбранного варианта и отдельное сохранение задачи', async ({
  page,
}) => {
  test.setTimeout(90000)
  const { call, project, create } = await setup(page, 'AIE')
  const issue = await create('Заказ для редактирования', {
    description: 'Сохранить начало.\nУточнить детали',
  })
  await configure(call, project.id)
  await page.goto('/t/north/i/' + issue.key)
  await btn(page, 'Изменить задачу').click()
  const form = page.getByRole('dialog', { name: 'Изменить задачу' })
  const area = form.getByLabel('Описание', { exact: true })
  await area.focus()
  await area.press('Control+End')
  await area.press('Shift+Home')
  await btn(form, 'Обработать фрагмент').click()
  const tools = page.getByRole('dialog', { name: 'Обработать фрагмент' })
  await expect(tools.locator('.ai-fragment')).toHaveText('Уточнить детали')
  await tools.getByLabel('Что подготовить').selectOption('TESTS')
  await generate(page, tools)
  await expect(tools.locator('.ai-proposal')).toHaveCount(2)
  await tools.getByRole('checkbox', { name: 'Выбрать предложение 2' }).check()
  await capture(page, 'ai-selection')
  await action(page, btn(tools, 'Заменить фрагмент · 1'), 'POST', '/apply')
  await expect(tools).toHaveCount(0)
  await expect(area).toHaveValue('Сохранить начало.\nВнести изменения в заказ')
  const read = () => call<IssueDetail>('/issues/' + issue.id)
  expect((await read()).description).toBe(issue.description)
  await action(page, btn(form, 'Сохранить'), 'PATCH', '/issues/' + issue.id)
  await expect(form).toHaveCount(0)
  expect((await read()).description).toBe('Сохранить начало.\nВнести изменения в заказ')
  await openMode(page, project.id, 'Редактор')
  const scratch = page.getByLabel('Черновик текста')
  await scratch.fill('Изменить только черновик')
  await btn(page, 'Выбрать весь текст').click()
  await btn(page, 'Обработать фрагмент').click()
  await generate(page)
  await page.getByRole('checkbox', { name: 'Выбрать предложение 1' }).check()
  await action(page, btn(page, 'Заменить фрагмент · 1'), 'POST', '/apply')
  await expect(scratch).toHaveValue('Открыть настройки заказа')
  expect((await read()).description).toBe('Сохранить начало.\nВнести изменения в заказ')
})

test('X4-02 AC-X4-01: поиск по вопросу с раскрытием неоднозначности и сводка со ссылкой на выбранную задачу', async ({
  page,
}) => {
  test.setTimeout(80000)
  const { call, project, create } = await setup(page, 'AIQ')
  const issue = await create('Новый заказ на доставку')
  const other = await create('Оставить за пределами выборки')
  await configure(call, project.id)
  await openMode(page, project.id, 'Поиск по вопросу')
  await page.getByLabel('Что найти', { exact: true }).fill('Где есть заказ?')
  await generate(page)
  await expect(page.getByText('Проверить период', { exact: true })).toBeVisible()
  await expect(page.locator('.ai-proposal code')).toContainText('project = ' + project.key)
  await capture(page, 'ai-query')
  await action(page, btn(page, 'Выполнить поиск'), 'POST', '/apply')
  await expect(page).toHaveURL(
    (url) => url.pathname.endsWith('/search') && url.searchParams.get('jql')?.includes(project.key) === true,
  )
  await expect(page.getByText(issue.summary, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(other.summary, { exact: true })).toHaveCount(0)
  await openMode(page, project.id, 'Сводка')
  await page.getByLabel('Задание', { exact: true }).fill('Собери сводку по задаче')
  await page.getByLabel('Найти задачу по названию или ключу').fill(issue.key)
  await page.getByRole('checkbox', { name: issue.key + ' · ' + issue.summary }).check()
  await generate(page)
  await expect(page.locator('.ai-proposal')).toContainText(issue.summary + ' [F1]')
  await expect(page.locator('.ai-facts')).not.toContainText(other.key)
  await capture(page, 'ai-summary')
  await page.locator('.ai-facts').getByRole('link', { name: issue.key, exact: true }).first().click()
  await expect(page).toHaveURL((url) => url.pathname.endsWith('/i/' + issue.key))
})
