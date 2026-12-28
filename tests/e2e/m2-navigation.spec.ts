import { expect, test } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('B2-04 стартовая вкладка и порядок разделов проекта сохраняются после перезагрузки', async ({
  page,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'TABM' : 'TABD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Вкладки ' + key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const url = '/t/north/p/' + key
  await page.goto(url + '/settings')
  const edit = page.getByRole('button', { name: 'Настроить вкладки' })
  await expect(edit).toBeVisible()
  await edit.press('Enter')
  const form = page.getByRole('dialog')
  await form.getByRole('button', { name: 'Выше · Доска' }).press('Enter')
  await form.getByLabel('Начальная вкладка').selectOption('list')
  await form.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(form).toHaveCount(0)
  await page.goto('/t/north/projects')
  await page.locator('.project-cards').getByRole('link', { name: project.name }).click()
  await expect(page).toHaveURL(new RegExp(url + '/list$'))
  await page.reload()
  const tabs = page.getByRole('navigation', { name: 'Разделы проекта' })
  await expect(tabs.getByRole('link').first()).toHaveAccessibleName('Доска')
  await expect(tabs.getByRole('link', { name: 'Список' })).toHaveAttribute('aria-current', 'page')
  await page.goto(url + '/summary')
  await expect(tabs.getByRole('link', { name: 'Обзор' })).toHaveAttribute('aria-current', 'page')
})

test('B2-04 тихие часы, уведомления и порядок личного меню', async ({ page }) => {
  await signIn(page, 'owner@north.test')
  await page.goto('/t/north/profile')
  const button = page.getByRole('button', { name: 'Меню и уведомления' })
  await expect(button).toBeVisible()
  await button.click()
  const form = page.getByRole('dialog')
  await form.getByRole('button', { name: 'Выше · Избранное' }).press('Enter')
  const assigned = form.getByRole('checkbox', { name: 'Назначение задачи' })
  await assigned.uncheck()
  const quiet = form.getByRole('checkbox', { name: 'Тихие часы' })
  await quiet.check()
  const start = form.getByLabel('Начало', { exact: true })
  const end = form.getByLabel('Окончание', { exact: true })
  await start.fill('21:30')
  await end.fill('21:30')
  const save = form.getByRole('button', { name: 'Сохранить', exact: true })
  await expect(save).toBeDisabled()
  await end.fill('08:15')
  await save.click()
  await expect(form).toHaveCount(0)
  await page.reload()
  await expect(page.locator('aside .side-nav .nav-link').nth(1)).toHaveText('Избранное')
  await button.click()
  await expect(assigned).not.toBeChecked()
  await expect(start).toHaveValue('21:30')
  await expect(end).toHaveValue('08:15')
  await quiet.uncheck()
  await assigned.check()
  await form.getByRole('button', { name: 'Ниже · Избранное' }).click()
  await save.click()
  await expect(form).toHaveCount(0)
  await expect(page.locator('aside .side-nav .nav-link').nth(1)).toHaveText('Поиск задач')
})
