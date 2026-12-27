import { expect, test } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('B2-06 архив проекта, прямые ссылки только для чтения и восстановление', async ({ page }) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'ARCM' : 'ARCD'
  const name = 'Годовой отчёт ' + key
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const issue = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types.find((type) => type.level === 0)!.id,
    summary: 'Собрать подписи ' + key,
  })
  const url = '/t/north/p/' + key
  const card = '/t/north/i/' + issue.key
  await page.goto(url + '/settings')
  const archive = page.getByRole('button', { name: 'Архивировать проект' })
  await expect(archive).toBeVisible()
  await archive.press('Enter')
  const modal = page.getByRole('dialog')
  await expect(modal).toContainText(name)
  await expect(modal).toContainText('Доступно задач · 1')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await archive.click()
  const confirm = modal.getByRole('button', { name: 'Архивировать', exact: true })
  await expect(confirm).toBeEnabled()
  await confirm.press('Enter')
  const readOnly = page.getByText('Только чтение', { exact: true })
  await expect(readOnly).toBeVisible()
  await expect(page).toHaveURL(new RegExp(url + '/summary$'))
  await expect(page.getByRole('link', { name: 'Настройки проекта' })).toHaveCount(0)
  await page.goto('/t/north/projects')
  await page.getByRole('link', { name: 'Архив проектов', exact: true }).click()
  const entry = page.getByRole('link', { name, exact: true })
  await expect(entry).toBeVisible()
  await entry.click()
  await page.getByRole('link', { name: 'Доска', exact: true }).click()
  await expect(page.getByText(issue.summary)).toBeVisible()
  await expect(page.locator('.card-options')).toHaveCount(0)
  await page.getByRole('link', { name: 'Список', exact: true }).click()
  await expect(page.getByText(issue.summary)).toBeVisible()
  await page.goto(card)
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  await expect(readOnly).toBeVisible()
  const edit = page.getByRole('button', { name: 'Изменить задачу', exact: true })
  await expect(edit).toHaveCount(0)
  await page.goto(url + '/summary')
  await page.getByRole('button', { name: 'Восстановить проект' }).click()
  await modal.getByRole('button', { name: 'Восстановить', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Настройки проекта' })).toBeVisible()
  await expect(readOnly).toHaveCount(0)
  await page.goto(card)
  await expect(edit).toBeVisible()
})
