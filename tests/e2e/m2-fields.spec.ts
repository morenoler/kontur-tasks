import { expect, test } from '@playwright/test'
import { signIn } from './m1-api.js'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { FieldDefinition } from '../../packages/contracts/src/fields.js'

test('B3-05 B3-06 W1-01 W1-03: обязательные поля раскрывают быструю форму, сохраняются в карточке и при переходе', async ({
  page,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'FLDM' : 'FLDD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Коллекция ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const root = '/projects/' + project.id
  const rules = { project_id: null, type_id: null, default_value: null }
  const access = { read_roles: ['project_admin', 'viewer', 'member'], write_roles: ['project_admin'] }
  const field = await call<FieldDefinition>(root + '/fields', 'POST', {
    ...access,
    name: 'Код поставки',
    kind: 'TEXT',
    options: [],
    contexts: [
      {
        ...rules,
        screens: ['CREATE', 'VIEW', 'EDIT'].map((operation) => ({
          operation,
          position: 1,
          required: operation !== 'VIEW',
        })),
      },
    ],
  })
  await call(root + '/fields', 'POST', {
    ...access,
    name: 'Канал поставки',
    kind: 'SINGLE_SELECT',
    options: ['Курьер', 'Самовывоз'].map((name) => ({ name, active: true })),
    contexts: [
      {
        ...rules,
        screens: ['TRANSITION', 'VIEW'].map((operation) => ({
          operation,
          position: 2,
          required: operation === 'TRANSITION',
        })),
      },
    ],
  })
  await page.goto('/t/north/p/' + key + '/list')
  const summary = 'Заказать упаковку ' + key
  await page.locator('.quick-trigger').first().click()
  const quick = page.locator('.quick-form')
  await quick.getByLabel('Название').fill(summary)
  await quick.getByLabel('Название').press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Создать задачу' })
  await expect(dialog.getByLabel('Название', { exact: true })).toHaveValue(summary)
  const first = dialog.getByLabel('Код поставки')
  await expect(first).toBeVisible()
  await expect(dialog.getByLabel('Канал поставки')).toHaveCount(0)
  const submit = dialog.getByRole('button', { name: 'Создать задачу', exact: true })
  await submit.press('Enter')
  await expect(dialog.getByText('Обязательное поле', { exact: true })).toBeVisible()
  await first.fill('ПС-314')
  const [created] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(root + '/issues')),
    submit.press('Enter'),
  ])
  expect(created.status()).toBe(201)
  const issue = (await created.json()) as IssueDetail
  const facts = page.locator('.issue-facts')
  await expect(dialog).toHaveCount(0)
  await expect(facts).toContainText('ПС-314')
  await page.getByRole('button', { name: 'Изменить задачу' }).press('Enter')
  const editor = page.getByRole('dialog', { name: 'Изменить задачу' })
  await editor.getByLabel('Код поставки').fill('ПС-315')
  await call('/issues/' + issue.id, 'PATCH', { custom_fields: { [field.id]: 'Склад-99' } }, issue.version)
  await expect(editor.locator('.conflict')).toContainText('Склад-99')
  await expect(editor.getByLabel('Код поставки')).toHaveValue('ПС-315')
  await editor.getByRole('button', { name: 'Применить к новой версии' }).press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(facts).toContainText('ПС-315')
  await page
    .locator('.issue-actions')
    .getByRole('button', { name: 'Изменить статус · ' + issue.key })
    .press('Enter')
  const move = page.getByRole('dialog', { name: 'Изменить статус' })
  await expect(move).toBeVisible()
  await expect(move.getByLabel('Код поставки')).toHaveCount(0)
  await move.getByLabel('Канал поставки').selectOption({ label: 'Курьер' })
  await move.getByRole('button', { name: 'Изменить статус', exact: true }).press('Enter')
  await expect(move).toHaveCount(0)
  await expect(facts).toContainText('Курьер')
  await page.reload()
  await expect(facts).toContainText('ПС-315')
  await expect(facts).toContainText('Курьер')
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1)
})

test('B3-05: администратор настраивает поле, проверяет миграцию и скрывает его', async ({ page }) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'CFGM' : 'CFGD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Настройки ' + key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const root = '/projects/' + project.id
  await page.goto('/t/north/p/' + key + '/settings')
  const fields = page.getByRole('region', { name: 'Пользовательские поля' })
  await fields.getByRole('button', { name: 'Добавить поле' }).click()
  const editor = page.getByRole('dialog', { name: 'Добавить поле' })
  await editor.getByLabel('Название поля').fill('Тираж')
  await editor.getByLabel('Тип поля').selectOption('TEXT')
  await editor.getByLabel('Обязательно при создании').check()
  await editor.getByRole('button', { name: 'Сохранить' }).press('Enter')
  const item = fields.locator('li').filter({ hasText: 'Тираж' })
  await expect(item).toContainText('Текст')
  const [field] = (await call<{ data: FieldDefinition[] }>(root + '/fields')).data
  const issue = await call<IssueDetail>(root + '/issues', 'POST', {
    summary: 'Печать',
    type_id: project.types[0]!.id,
    custom_fields: { [field!.id]: '120' },
  })
  await item.getByRole('button', { name: /Изменить тип/ }).click()
  const modal = page.getByRole('dialog', { name: 'Изменить тип поля' })
  await modal.getByLabel('Новый тип').selectOption('NUMBER')
  await modal.getByRole('button', { name: 'Проверить значения' }).press('Enter')
  await expect(modal).toContainText('Значений для переноса · 1')
  await modal.getByRole('button', { name: 'Применить преобразование' }).press('Enter')
  await expect(item).toContainText('Число')
  expect((await call<IssueDetail>('/issues/' + issue.id)).custom_fields[0]!.value).toBe(120)
  await item.getByRole('button', { name: /Настроить поле/ }).click()
  const edit = page.getByRole('dialog', { name: 'Настроить поле' })
  await edit.getByLabel('Поле активно').uncheck()
  await edit.getByRole('button', { name: 'Сохранить' }).press('Enter')
  await expect(item).toContainText('Скрыто')
  expect((await call<IssueDetail>('/issues/' + issue.id)).custom_fields).toEqual([])
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1)
})
