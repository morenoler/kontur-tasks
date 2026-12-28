import { test, expect } from '@playwright/test'
import type { AiSession } from '../../packages/contracts/src/ai-model.js'
import type { AiReport } from '../../packages/contracts/src/ai-sessions.js'
import type { AiSettings } from '../../packages/contracts/src/ai-settings.js'
import { home, openMode, generate, action, setup, btn, apiSettings, configure } from './m6-ai-helpers.js'
import { capture } from './m3-analytics-helpers.js'

test('X4-01 X4-02 X4-03 X4-04 AC-X4-01: администратор подключает модель, две из пяти задач, повторное подтверждение без дубликатов', async ({
  page,
}) => {
  test.setTimeout(100000)
  const { call, project, key } = await setup(page, 'AIN')
  await configure(call)
  const usage = () => call<AiReport>(apiSettings + '/usage')
  const before = await usage()
  await page.goto(home)
  await expect(page.getByRole('heading', { name: 'Помощник выключен' })).toBeVisible()
  await page.getByRole('link', { name: 'Модель и расходы' }).click()
  await page.getByLabel('Модель', { exact: true }).selectOption('local-model:v1')
  await page.getByRole('checkbox', { name: new RegExp('^' + key + ' ·') }).check()
  for (const name of ['Название', 'Описание', 'Создать задачу']) {
    await page.getByRole('checkbox', { name, exact: true }).check()
  }
  await page.getByLabel('Запросов в день').fill('100')
  await page.getByLabel('Входящие', { exact: true }).fill('2000')
  await page.getByLabel('Исходящие', { exact: true }).fill('3000')
  await capture(page, 'ai-policy')
  const configured = await action(page, btn(page, 'Подключить модель'), 'PUT', apiSettings)
  expect(((await configured.json()) as AiSettings).available).toBe(true)
  await expect(btn(page, 'Отключить модель')).toBeVisible()
  await openMode(page, project.id, 'Разбор заметок')
  await page.getByLabel('Заметки встречи').fill('Проверить адрес, договор, регион, оплату и уведомления.')
  await capture(page, 'ai-notes')
  await generate(page)
  await expect(page.locator('.ai-proposal')).toHaveCount(5)
  await page.getByRole('checkbox', { name: 'Выбрать предложение 2', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Выбрать предложение 4', exact: true }).check()
  await page.locator('.ai-proposal').first().scrollIntoViewIfNeeded()
  await capture(page, 'ai-review')
  const response = await action(page, btn(page, 'Подтвердить выбранное · 2'), 'POST', '/apply')
  const receipt = await response.json()
  expect(receipt.state).toBe('APPLIED')
  const path = '/ai/sessions/' + receipt.id
  await expect(page.getByRole('heading', { name: 'Результат' })).toBeVisible()
  const applied = await call<AiSession>(path)
  expect(applied.results).toHaveLength(2)
  expect(await call(path + '/apply', 'POST', response.request().postDataJSON(), 3)).toEqual(receipt)
  const found = await call<{ data: { summary: string }[] }>('/search', 'POST', {
    jql: 'project = ' + key,
    fields: ['summary'],
  })
  expect(found.data.map((i) => i.summary).sort()).toEqual(['Запросить договор', 'Подключить оплату'])
  await page.getByRole('link', { name: 'Модель и расходы' }).click()
  const latest = (await usage()).data.find(
    (item) => item.currency === 'RUB' && item.model === 'local-model:v1',
  )!
  const previous = before.data.find(
    (item) => item.currency === latest.currency && item.model === latest.model && item.day === latest.day,
  )
  expect(Number(latest.cost) - Number(previous?.cost ?? 0)).toBeCloseTo(0.4, 6)
  expect(latest.requests - (previous?.requests ?? 0)).toBe(1)
  await expect(
    page.getByRole('cell', { name: latest.cost.replace('.', ',') + ' RUB', exact: true }),
  ).toBeVisible()
  await expect(page.locator('.ai-ledger time[datetime="' + latest.day + '"]').first()).toBeVisible()
  await action(page, btn(page, 'Отключить модель'), 'PUT', apiSettings)
  await expect(btn(page, 'Подключить модель')).toBeVisible()
})
