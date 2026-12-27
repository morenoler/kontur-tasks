import { expect, test } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('B3-07 AC-B3-02 CLASSIC в интерфейсе назначает исполнителя, сохраняет решение при закрытии и очищает при открытии', async ({
  page,
}) => {
  const { call, me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'CLSM' : 'CLSD'
  await page.goto('/t/north/projects')
  await page.locator('.page-head').getByRole('button', { name: 'Создать проект', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название проекта').fill('Договоры ' + key)
  await dialog.getByLabel('Ключ проекта').fill(key)
  await dialog.getByLabel('Шаблон проекта').selectOption('CLASSIC')
  const [res] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/projects')),
    dialog.getByRole('button', { name: 'Создать проект', exact: true }).press('Enter'),
  ])
  expect(res.status()).toBe(201)
  const project = (await res.json()) as ProjectDetail
  expect(project.template).toBe('CLASSIC')
  await expect(page.locator('.workflow-row')).toContainText('Открыта повторно')
  const issue = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types.find((item) => item.code === 'TASK')!.id,
    summary: 'Обращение ' + key,
  })
  await page.goto('/t/north/i/' + issue.key)
  const status = page.locator('.issue-actions .status-badge')
  await expect(status).toHaveText('Открыта')
  async function move(label: string | undefined, resolve = false) {
    const open = page.getByRole('button', { name: 'Изменить статус · ' + issue.key })
    await expect(open).toBeEnabled()
    await open.press('Enter')
    if (label) await dialog.getByLabel('Переход').first().selectOption({ label })
    const form = dialog.getByRole('button', { name: 'Изменить статус', exact: true })
    await expect(form).toBeEnabled()
    const choice = dialog.locator('select[name="resolution_id"]')
    if (resolve) await choice.selectOption({ label: 'Исправлено' })
    else await expect(choice).toHaveCount(0)
    if (label?.startsWith('Начать')) await expect(dialog).toContainText('Вы станете исполнителем')
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/transitions')),
      form.press('Enter'),
    ])
    expect(response.status()).toBe(200)
    await expect(dialog).toHaveCount(0)
    const result = (await response.json()) as IssueDetail
    await expect(status).toHaveText(result.status.name)
    return result
  }
  expect((await move('Начать работу · В работе')).assignee_id).toBe(me.user.id)
  const resolved = await move('Решить · Решена', true)
  expect(resolved.resolved_at).toBeTruthy()
  const closed = await move('Закрыть · Закрыта')
  expect(closed.resolved_at).toBe(resolved.resolved_at)
  const opened = await move(undefined)
  expect(opened.resolution_id).toBeNull()
  expect(opened.status.code).toBe('REOPENED')
  expect((await move('Закрыть · Закрыта', true)).status.code).toBe('CLOSED')
})
