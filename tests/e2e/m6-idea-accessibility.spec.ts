import { test, expect } from '@playwright/test'
import { checkPage } from './accessibility.js'
import { btn } from './m3-analytics-helpers.js'
import { product } from './m6-discovery-helpers.js'

test('Q1-08 B2-05 S4-01 S4-03: доступность идеи, матрицы, формы создания и доски этапов', async ({
  page,
}, info) => {
  test.setTimeout(130000)
  const f = await product(page, 'YID')
  const idea = await f.idea('Подготовить заказ заранее и отправить напоминание о доставке')
  await f.idea('Проверка остатков', { impact: 1, effort: 5 })
  await page.setViewportSize(
    info.project.name === 'mobile' ? { width: 360, height: 800 } : { width: 720, height: 450 },
  )
  await page.goto(f.path + '/list')
  const trigger = page.locator('.idea-list').getByRole('button', { name: new RegExp(idea.title) })
  await expect(trigger).toBeVisible()
  await checkPage(page)
  const dialog = page.getByRole('dialog')
  await trigger.press('Enter')
  await expect(dialog.getByRole('heading', { name: idea.title })).toBeVisible()
  await checkPage(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  const create = btn(page, 'Создать идею')
  await create.press('Enter')
  await expect(dialog.getByLabel('Название идеи')).toBeFocused()
  await checkPage(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(create).toBeFocused()
  await page.getByRole('link', { name: 'Матрица', exact: true }).press('Enter')
  await expect(page.locator('.idea-matrix-layout')).toContainText(idea.title)
  await checkPage(page)
  await page.getByRole('link', { name: 'Доска этапов', exact: true }).press('Enter')
  await expect(page.locator('.idea-stages')).toContainText(idea.title)
  await checkPage(page)
})
