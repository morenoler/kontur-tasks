import { expect, test } from '@playwright/test'
import type { PortfolioReceipt } from '../../packages/contracts/src/portfolio-model.js'
import { btn, capture } from './m3-analytics-helpers.js'
import { action, field } from './m6-discovery-helpers.js'
import { preparePortfolio, programs, periods } from './m6-portfolio-helpers.js'

test('S4-06 AC-S4-04: цель, программа и два согласования, перенос срока возвращает только первую команду', async ({
  page,
}) => {
  test.setTimeout(105000)
  const f = await preparePortfolio(page, 'PFA')
  const { goal, title, dialog, plan, period, firstTeam, secondTeam, a, b, blocker, scenario } = f
  await page.goto('/t/north/goals/' + goal.id)
  await page.locator('.goal-actions').getByRole('link', { name: 'Портфель' }).click()
  await btn(page, 'Создать программу').click()
  await field(dialog, 'Программа').fill(title)
  await expect(field(dialog, 'Стратегическая цель')).toHaveValue(goal.id)
  await expect(field(dialog, 'Руководитель программы')).toHaveValue(f.me.user.id)
  await action(page, btn(dialog, 'Создать программу'), 'POST', programs, 201)
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  await btn(page, 'Добавить период').click()
  await field(dialog, 'Название периода').fill(period)
  await field(dialog, 'План').selectOption(plan.id)
  await expect(field(dialog, 'Сценарий')).toHaveValue(scenario.id)
  await btn(dialog, 'Выбрать все доступные').click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await field(dialog, 'Конец периода').fill('2027-05-01')
  await expect(btn(dialog, 'Добавить период')).toBeDisabled()
  await field(dialog, 'Конец периода').fill('2027-03-01')
  await capture(page, 'portfolio-period')
  const response = await action(page, btn(dialog, 'Добавить период'), 'POST', periods, 201)
  const { id } = (await response.json()) as PortfolioReceipt
  const one = page.getByRole('article', { name: firstTeam.name })
  const two = page.getByRole('article', { name: secondTeam.name })
  await expect(one).toContainText(a.key)
  await expect(two).toContainText(b.key)
  await expect(two).toContainText('Заблокирован')
  await expect(two.getByRole('link', { name: blocker.key })).toBeVisible()
  await f.decide(id, firstTeam, 'Успеваем к запуску')
  await f.decide(id, secondTeam, 'Маршруты согласованы')
  const original = await f.read(id)
  expect(original.commitments.map((c) => c.state)).toEqual(['CONFIRMED', 'CONFIRMED'])
  await f.call(f.path, 'PATCH', { changes: [{ issue_id: a.id, due_date: '2027-02-11' }] }, scenario.version)
  await btn(page, 'Обновить данные').click()
  await expect(one).toContainText('На подтверждении')
  await expect(one.locator('time[datetime="2027-02-11"]')).toHaveText(/11\s+фев.*2027/)
  await expect(two).toContainText('Подтверждено')
  await expect(two).toContainText('Маршруты согласованы')
  const changed = await f.read(id)
  expect(changed.commitments.find((c) => c.team.id === secondTeam.id)).toEqual(
    original.commitments.find((c) => c.team.id === secondTeam.id),
  )
  await one.scrollIntoViewIfNeeded()
  await capture(page, 'portfolio-commitments')
  await page.locator('summary').filter({ hasText: 'История периода' }).click()
  const first = page.locator('summary').filter({ hasText: 'Базовая версия 1' })
  await first.click()
  await expect(page.locator('.pf-baseline[open] time[datetime="2027-02-02"]').first()).toHaveText(
    /2\s+фев.*2027/,
  )
  await expect(page.locator('.pf-answer')).toHaveCount(2)
  await expect(page.locator('.pf-answer').filter({ hasText: 'Успеваем к запуску' })).toHaveCount(1)
  await first.scrollIntoViewIfNeeded()
  await capture(page, 'portfolio-history')
})

test('S4-06: устаревшее подтверждение, отказ и исключение эпика из периода', async ({ page }) => {
  test.setTimeout(90000)
  const f = await preparePortfolio(page, 'PFB')
  const { item } = await f.createPeriod()
  const { dialog, a, b, scenario, firstTeam, secondTeam } = f
  const one = page.getByRole('article', { name: firstTeam.name })
  await btn(one, 'Дать ответ').click()
  await dialog.getByRole('radio', { name: 'Подтвердить объём и сроки' }).check()
  await f.call(f.path, 'PATCH', { changes: [{ issue_id: a.id, due_date: '2027-02-23' }] }, scenario.version)
  await action(page, btn(dialog, 'Записать решение'), 'POST', periods + '/' + item.id + '/commitments', 412)
  await expect(dialog.getByRole('alert')).toContainText('Данные изменились')
  await btn(dialog, 'Отмена').click()
  await btn(page, 'Обновить данные').click()
  await expect(one.locator('time[datetime="2027-02-23"]')).toHaveText(/23\s+фев.*2027/)
  await f.decide(item.id, firstTeam, 'Нужна ещё одна неделя', false)
  await expect(one).toContainText('Отклонено')
  await btn(page, 'Изменить период').click()
  await field(dialog, b.key + ' ' + b.summary).uncheck()
  await action(page, btn(dialog, 'Сохранить'), 'PUT', periods + '/' + item.id)
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('article', { name: secondTeam.name })).toHaveCount(0)
  await expect(one).toContainText('Нужна ещё одна неделя')
  await expect(one).toContainText('Отклонено')
  await page.getByRole('link', { name: 'Открыть сценарий' }).click()
  await expect(page.getByRole('heading', { name: f.plan.name })).toBeVisible()
})
