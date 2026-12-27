import { expect, test, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

async function newProject(page: Page, key: string) {
  await page.goto('/t/north/projects')
  await page.locator('.page-head').getByRole('button', { name: 'Создать проект', exact: true }).click()
  const form = page.getByRole('dialog')
  await form.getByLabel('Название проекта').fill('Проект ' + key)
  await form.getByLabel('Ключ проекта').fill(key)
  return form
}
async function save(page: Page) {
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/projects')),
    page.getByRole('dialog').getByRole('button', { name: 'Создать проект', exact: true }).press('Enter'),
  ])
  expect(res.status()).toBe(201)
  return (await res.json()) as ProjectDetail
}
test('B2-02 B3-05 W1-01 шаблоны проектов открывают закупку с формой, суммой, валютой и согласующим', async ({
  page,
}) => {
  const { me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'BUYM' : 'BUYD'
  const form = await newProject(page, key)
  await expect(form.getByLabel('Шаблон проекта').getByRole('option')).toHaveCount(8)
  await form.getByLabel('Шаблон проекта').selectOption('PROCUREMENT')
  await expect(form.getByRole('radio', { name: /Бизнес-проект/ })).toBeChecked()
  await expect(form.getByText(/Обязательны сумма/)).toBeVisible()
  const p = await save(page)
  await expect(page).toHaveURL(new RegExp('/p/' + key + '/list'))
  await page.locator('.quick-trigger').first().click()
  const input = page.locator('.quick-form').getByLabel('Название')
  await input.fill('Комплект для офиса')
  await input.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Создать задачу' })
  await expect(dialog.getByLabel('Название', { exact: true })).toHaveValue('Комплект для офиса')
  await dialog.getByLabel('Сумма').fill('13000')
  await dialog.getByLabel('Валюта').selectOption({ label: 'RUB' })
  await dialog.getByLabel('Согласующий').selectOption(me.user.id)
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + p.id + '/issues'),
    ),
    dialog.getByRole('button', { name: 'Создать задачу', exact: true }).press('Enter'),
  ])
  expect(res.status()).toBe(201)
  const issue = (await res.json()) as IssueDetail
  expect(issue.key).toBe(key + '-1')
  expect(issue.custom_fields).toHaveLength(3)
  await expect(page.getByRole('heading', { name: 'Комплект для офиса' })).toBeVisible()
})
test('B2-01 B2-02 B1-05 шаблоны проектов связывают подбор персонала с общей схемой и закрывают подзадачи', async ({
  page,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'HRM' : 'HRD'
  const source = await call<ProjectDetail>('/projects', 'POST', {
    name: 'Персонал ' + key,
    key: key + '1',
    template: 'RECRUITING',
    kind: 'BUSINESS',
    management_mode: 'COMPANY',
  })
  const form = await newProject(page, key)
  await form.getByLabel('Управление проектом').selectOption('COMPANY')
  await form.getByRole('combobox', { name: 'Общая схема', exact: true }).selectOption(source.scheme_id)
  await expect(form.getByLabel('Шаблон проекта')).toHaveValue('RECRUITING')
  await expect(form.getByLabel('Шаблон проекта')).toBeDisabled()
  const p = await save(page)
  expect(p.scheme_id).toBe(source.scheme_id)
  expect(p.default_security_level_id).not.toBe(source.default_security_level_id)
  await expect(page).toHaveURL(new RegExp('/p/' + key + '/list'))
  await page.locator('.quick-trigger').first().click()
  const input = page.locator('.quick-form').getByLabel('Название')
  await input.fill('Кандидат')
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/issues')),
    input.press('Enter'),
  ])
  const candidate = (await res.json()) as IssueDetail
  expect(candidate.security_level_id).toBe(p.default_security_level_id)
  await page.goto('/t/north/i/' + candidate.key)
  await page.getByRole('button', { name: 'Добавить подзадачу' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Создать задачу' })
  await dialog.getByLabel('Название', { exact: true }).fill('Организовать интервью')
  const button = dialog.getByRole('button', { name: 'Создать задачу', exact: true })
  await expect(button).toBeEnabled()
  const [child] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/issues')),
    button.press('Enter'),
  ])
  expect(child.status()).toBe(201)
  expect((await child.json()).security_level_id).toBe(p.default_security_level_id)
})
