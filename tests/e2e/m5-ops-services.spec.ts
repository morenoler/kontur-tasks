import { test, expect } from '@playwright/test'
import type { OpsService, OnCallShifts } from '../../packages/contracts/src/ops-services.js'
import { btn, roster, capture } from './m5-ops-helpers.js'
test('S2-01: регистрация сервиса с деревом зависимостей, видимость при отказе и условия эскалации', async ({
  page,
}) => {
  const f = await roster(page, 'OPS')
  const first = await f.create({ name: 'База ' + f.key })
  await page.goto(f.route)
  await btn(page, 'Добавить сервис').press('Enter')
  const form = page.getByRole('dialog')
  await form.getByLabel('Название сервиса').fill(f.input.name)
  await form.getByLabel('Владелец сервиса').selectOption(f.me.user.id)
  await form.getByLabel('Команда поддержки').selectOption(f.support.id)
  await form.getByLabel('Резервный дежурный').selectOption(f.ivan)
  await form.getByLabel('Критичность').selectOption('HIGH')
  await form.getByLabel('Вызов руководителя, сек.').fill('300')
  await expect(btn(form, 'Сохранить')).toBeDisabled()
  await form.getByLabel('Вызов руководителя, сек.').fill('600')
  await form.getByRole('checkbox', { name: new RegExp(first.name) }).check()
  await capture(page, 'ops-editor')
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/ops/services'),
  )
  await btn(form, 'Сохранить').press('Enter')
  const service = (await (await response).json()) as OpsService
  expect(service.dependency_ids).toEqual([first.id])
  await expect(form).toHaveCount(0)
  const selector = page.getByLabel('Текущий сервис')
  await expect(selector).toHaveValue(service.id)
  await selector.selectOption(first.id)
  await expect(page).toHaveURL(new RegExp('service=' + first.id))
  await expect(selector).toHaveValue(first.id)
  await expect(btn(page, 'Обзор')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('region', { name: 'Область влияния' })).toContainText(service.name)
  await capture(page, 'ops-impact')
})
test('S2-03: смена в часовом поясе, замена, граница интервала и запрет пересекающихся замен', async ({
  page,
}) => {
  const f = await roster(page, 'DUT')
  const service = await f.create()
  await page.goto(f.route + '?service=' + service.id + '&tab=duty')
  const form = page.getByRole('dialog')
  await btn(page, 'Добавить смену').press('Enter')
  await form.getByLabel('Дежурный', { exact: true }).selectOption(f.ivan)
  await form.getByLabel('Часовой пояс').fill('Asia/Yekaterinburg')
  await form.getByLabel('Начало смены', { exact: true }).fill('2029-01-08T09:00')
  await form.getByLabel('Конец смены', { exact: true }).fill('2029-01-08T18:00')
  await btn(form, 'Сохранить').press('Enter')
  await expect(form).toHaveCount(0)
  const shifts = () => f.call<OnCallShifts>('/ops/services/' + service.id + '/shifts')
  expect((await shifts()).data[0]).toMatchObject({
    user_id: f.ivan,
    start_at: '2029-01-08T04:00:00.000Z',
    end_at: '2029-01-08T13:00:00.000Z',
    override: false,
  })
  await btn(page, 'Добавить смену').press('Enter')
  await form.getByLabel('Дежурный', { exact: true }).selectOption(f.owner)
  await form.getByLabel('Часовой пояс').fill('UTC')
  await form.getByLabel('Начало смены', { exact: true }).fill('2029-01-08T06:00')
  await form.getByLabel('Конец смены', { exact: true }).fill('2029-01-08T07:00')
  await expect(btn(form, 'Сохранить')).toBeEnabled()
  await form.getByRole('checkbox', { name: 'Замена' }).check()
  await capture(page, 'ops-shift')
  await btn(form, 'Сохранить').press('Enter')
  await expect(form).toHaveCount(0)
  const temporary = (await shifts()).data.find((row) => row.override)!
  await page.getByLabel('Часовой пояс проверки').fill('UTC')
  await page.getByLabel('На момент', { exact: true }).fill('2029-01-08T06:00')
  await btn(page, 'Проверить дежурного').press('Enter')
  await expect(page.getByRole('region', { name: 'Дежурный на момент проверки' })).toContainText(
    temporary.user_name,
  )
  await page.getByLabel('На момент', { exact: true }).fill('2029-01-08T07:00')
  await btn(page, 'Проверить дежурного').press('Enter')
  await expect(page.getByRole('region', { name: 'Дежурный на момент проверки' })).toContainText('Иван')
  await capture(page, 'ops-duty')
  await btn(page, 'Добавить смену').press('Enter')
  await form.getByLabel('Дежурный', { exact: true }).selectOption(f.owner)
  await form.getByLabel('Часовой пояс').fill('UTC')
  await form.getByLabel('Начало смены', { exact: true }).fill('2029-01-08T06:10')
  await form.getByLabel('Конец смены', { exact: true }).fill('2029-01-08T06:35')
  await form.getByRole('checkbox', { name: 'Замена' }).check()
  await expect(btn(form, 'Сохранить')).toBeDisabled()
  await btn(form, 'Отмена').press('Enter')
  await page.getByRole('button', { name: 'Удалить смену · ' + temporary.user_name }).press('Enter')
  await btn(form, 'Удалить').press('Enter')
  await expect(form).toHaveCount(0)
  expect((await shifts()).data).toHaveLength(1)
})
