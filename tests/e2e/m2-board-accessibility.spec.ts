import { test, expect } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { checkPage } from './accessibility.js'
import { signIn } from './m1-api.js'

test('Q1-08 B2-05 P1-02: доступность доски, управления карточкой и поиска с клавиатуры', async ({
  page,
}, info) => {
  test.setTimeout(120000)
  const mobile = info.project.name === 'mobile'
  const { call } = await signIn(page)
  const key = mobile ? 'YBKM' : 'YBKD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Проверка каталога ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const task = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    summary: 'Сверить расписание следующей поставки с каталогом',
    type_id: project.types.find((t) => t.level === 0)!.id,
    labels: ['поставка', 'витрина'],
  })
  await page.setViewportSize({ width: mobile ? 360 : 720, height: mobile ? 800 : 450 })
  await page.goto('/t/north/p/' + key + '/board')
  const card = page.locator('[data-card-key="' + task.key + '"]')
  const board = page.getByRole('region', { name: 'Доска проекта', exact: true })
  await expect(board.getByRole('region', { name: 'Колонки доски', exact: true })).toBeVisible()
  await expect(card).toBeVisible()
  await checkPage(page)
  const action = card.locator('.card-options')
  await expect(action).toHaveAccessibleName(new RegExp(task.key))
  await action.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await checkPage(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(action).toBeFocused()
  const link = card.getByRole('link', { name: new RegExp(task.key) })
  await link.press('Enter')
  await expect(page.getByRole('heading', { name: task.summary, exact: true })).toBeVisible()
  await checkPage(page)
  const detailAction = page.locator('.issue-actions .status-action')
  await detailAction.press('Enter')
  const movement = page.getByRole('dialog', { name: 'Изменить статус', exact: true })
  await expect(movement).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(movement).toHaveCount(0)
  await expect(detailAction).toBeFocused()
  await page.goto('/t/north/search')
  const main = page.getByRole('main')
  const filter = main.getByRole('group', { name: 'Условие 1' })
  await filter.getByLabel('Поле').selectOption('project')
  await filter.getByLabel('Значение · Проект').selectOption(key)
  await main.getByRole('button', { name: 'Найти', exact: true }).press('Enter')
  const table = main.getByRole('table', { name: 'Список задач' })
  await expect(table.getByRole('link', { name: task.key })).toBeVisible()
  await checkPage(page)
  await main.getByRole('button', { name: 'JQL', exact: true }).press('Enter')
  await expect(main.getByLabel('Запрос JQL')).toBeVisible()
  await checkPage(page)
})
