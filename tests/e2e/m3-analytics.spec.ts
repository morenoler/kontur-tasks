import { test, expect } from '@playwright/test'
import { btn, setup, capture } from './m3-analytics-helpers.js'
import type { Release } from '../../packages/contracts/src/releases.js'

test('P5-04 P5-06: выбор колонок контрольной диаграммы, накопительный поток и очередь', async ({ page }) => {
  const { root, create } = await setup(page, 'FLW')
  const issue = await create('Спроектировать фильтр')
  await page.goto(root + '/board')
  await btn(page, 'Отчёт по доске').press('Enter')
  const dialog = page.getByRole('dialog', { name: /Отчёт по доске/ })
  const report = dialog.getByRole('combobox', { name: 'Вид отчёта' })
  const apply = btn(dialog, 'Рассчитать')
  await report.selectOption('CONTROL')
  await expect(apply).toBeDisabled()
  await dialog.getByRole('group', { name: 'Колонки доски' }).getByRole('checkbox').first().press('Space')
  await apply.click()
  await expect(dialog.getByRole('heading', { name: 'Контрольная диаграмма' })).toBeVisible()
  await expect(dialog).toContainText('95-й процентиль')
  await report.selectOption('FLOW')
  await apply.click()
  await expect(dialog.getByRole('img', { name: 'Накопительная диаграмма потока' })).toBeVisible()
  await dialog.getByText('Таблица значений', { exact: true }).click()
  await expect(dialog.getByRole('table').getByRole('row').last()).toContainText('1')
  await capture(page, 'flow')
  await report.selectOption('QUEUE')
  await apply.click()
  await expect(dialog.getByRole('heading', { name: 'Очередь и загрузка' })).toBeVisible()
  await expect(dialog).toContainText('Без исполнителя')
  await dialog.getByRole('button', { name: /Открытые · 1/ }).click()
  const drawer = page.getByRole('dialog', { name: /Открытые/ })
  await expect(drawer.getByRole('link', { name: new RegExp(issue.key) })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await capture(page, 'queue')
})

test('P5-05: отчёт по релизу и эпику показывает исходные недели и причину отсутствия прогноза', async ({
  page,
}) => {
  const { call, root, project, create } = await setup(page, 'PRG')
  const epic = await create('Выставка', { type_id: project.types.find((t) => t.level === 1)!.id })
  const issue = await create('Собрать стенд', { parent_id: epic.id, points: 3 })
  const release = await call<Release>('/projects/' + project.id + '/releases', 'POST', { name: 'Версия 4' })
  await call(
    '/issues/' + issue.id + '/releases',
    'PUT',
    { fix_ids: [release.id], affects_ids: [] },
    issue.version,
  )
  await page.goto(root + '/summary')
  await btn(page, 'Отчёт по проекту').click()
  const dialog = page.getByRole('dialog', { name: /Отчёт по проекту/ })
  const report = dialog.getByRole('combobox', { name: 'Вид отчёта' })
  const apply = btn(dialog, 'Рассчитать')
  await report.selectOption('RELEASE')
  await dialog.getByRole('combobox', { name: 'Версия', exact: true }).selectOption(release.id)
  await dialog.getByRole('combobox', { name: 'Единица' }).selectOption('POINTS')
  await apply.click()
  await expect(dialog.getByRole('heading', { name: /Версия 4/ })).toBeVisible()
  await expect(dialog).toContainText('Недостаточно данных')
  await expect(dialog.getByRole('list', { name: 'Четыре полные недели' }).getByRole('listitem')).toHaveCount(
    4,
  )
  await report.selectOption('EPIC')
  await dialog.getByRole('combobox', { name: 'Эпик', exact: true }).selectOption(epic.id)
  await apply.click()
  await expect(dialog.getByRole('heading', { name: /Выставка/ })).toBeVisible()
  await expect(dialog).toContainText('Недостаточно данных')
  await capture(page, 'forecast')
})

test('P5-07 P4-06: настраиваемый отчёт по меткам, детализация сегмента, обязательные параметры поставок', async ({
  page,
}) => {
  const { root, create } = await setup(page, 'CST')
  const issue = await create('Задача со сметой', { points: 5, labels: ['апрель', 'финансы'] })
  await page.goto(root + '/summary')
  await btn(page, 'Отчёт по проекту').click()
  const dialog = page.getByRole('dialog', { name: /Отчёт по проекту/ })
  const report = dialog.getByRole('combobox', { name: 'Вид отчёта' })
  const apply = btn(dialog, 'Рассчитать')
  await report.selectOption('CUSTOM')
  await dialog.getByRole('combobox', { name: 'Показатель' }).selectOption('SUM_POINTS')
  await dialog.getByRole('combobox', { name: 'Группировка' }).selectOption('LABEL')
  await apply.click()
  await expect(dialog).toContainText('Сумма по группам может превышать итог')
  await expect(dialog.locator('.analytics-total')).toContainText('5')
  await dialog.getByRole('button', { name: /апрель/ }).click()
  const drawer = page.getByRole('dialog', { name: 'апрель' })
  await expect(drawer.getByRole('link')).toContainText(issue.key)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await report.selectOption('DELIVERY')
  await expect(apply).toBeDisabled()
  await dialog.getByLabel('Сервис', { exact: true }).fill('orders')
  await expect(apply).toBeDisabled()
  await dialog.getByLabel('Среда', { exact: true }).fill('production')
  await apply.click()
  await expect(dialog).toContainText('Медиана времени до поставки')
  await expect(dialog).toContainText('Развёртываний в неделю')
})
