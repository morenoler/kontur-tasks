import { test, expect } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'

test('S1-01 S1-03: создание службы, доступность прежних шаблонов и назначение специалиста поддержки', async ({
  page,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'SUPM' : 'SUPD'
  await page.goto('/t/north/projects')
  await btn(page.locator('.page-head'), 'Создать проект').click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Название проекта').fill('Поддержка ' + key)
  await form.getByLabel('Ключ проекта').fill(key)
  const templates = form.getByLabel('Шаблон проекта')
  await expect(templates.locator('option')).toHaveCount(8)
  await form.getByRole('radio', { name: /Служба поддержки/ }).press('Space')
  await expect(templates).toHaveValue('SERVICE')
  await expect(templates.locator('option')).toHaveCount(1)
  await form.getByRole('radio', { name: /Разработка ПО/ }).press('Space')
  await expect(templates).toHaveValue('STANDARD')
  await form.getByRole('radio', { name: /Служба поддержки/ }).press('Space')
  await capture(page, 'service-project')
  const response = page.waitForResponse(
    (r) => r.request().method() === 'POST' && r.url().endsWith('/projects'),
  )
  await btn(form, 'Создать проект').press('Enter')
  const res = await response
  expect(res.status()).toBe(201)
  const project = (await res.json()) as ProjectDetail
  expect(project.kind).toBe('SERVICE')
  await expect(form).toHaveCount(0)
  await page.goto('/t/north/p/' + key + '/settings')
  await btn(page, 'Управлять доступом').click()
  await form.getByRole('button', { name: /Иван/ }).click()
  await form.getByRole('combobox', { name: 'Проектная роль · Иван' }).selectOption('agent')
  await btn(form, 'Проверить изменения').click()
  await expect(form).toContainText('Специалист поддержки')
  await btn(form, 'Подтвердить изменения').click()
  await expect(form).toHaveCount(0)
  const updated = await call<ProjectDetail>('/projects/' + project.id)
  expect(updated.members.some((m) => m.name === 'Иван' && m.role === 'agent')).toBe(true)
})
