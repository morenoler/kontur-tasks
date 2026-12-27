import { expect, test } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('B2-04 B2-06 недавние карточки, обсуждения и личное избранное для доски и фильтра', async ({ page }) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'HMOB' : 'HDES'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Отгрузка ' + key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const issue = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types.find((type) => type.level === 0)!.id,
    summary: 'Уточнить время доставки ' + key,
  })
  const filter = await call<{ id: string; name: string }>('/filters', 'POST', {
    name: 'Сроки ' + key,
    jql: 'project = ' + key,
    columns: ['summary'],
  })
  await call('/issues/' + issue.id + '/comments', 'POST', {
    body: 'Принимаем до 19:00',
    visibility: 'SHARED',
  })
  const url = '/t/north/i/' + issue.key
  await page.goto(url)
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  await page.goto('/t/north/home')
  const home = page.locator('.home')
  for (const name of ['Недавние обсуждения', 'Недавно открытые задачи', 'Рекомендации']) {
    const region = home.getByRole('region', { name })
    await expect(region.getByRole('link', { name: new RegExp(issue.key) })).toBeVisible()
  }
  const boardPath = '/t/north/p/' + key + '/board?board_id=' + project.board_id
  await page.goto(boardPath)
  const bar = page.locator('.board-toolbar')
  await bar.getByRole('button', { name: 'Добавить доску в избранное' }).click()
  await expect(bar.getByRole('button', { name: 'Убрать доску из избранного' })).toBeEnabled()
  await page.goto('/t/north/search?filter_id=' + filter.id)
  await page.getByRole('button', { name: 'Добавить фильтр в избранное' }).click()
  await expect(page.getByRole('button', { name: 'Убрать фильтр из избранного' })).toBeEnabled()
  const favorites = '/t/north/home?tab=favorites'
  await page.goto(favorites)
  const saved = home.getByRole('link', { name: filter.name })
  await expect(saved).toHaveAttribute('href', '/t/north/search?filter_id=' + filter.id)
  const board = home.locator('a[href="' + boardPath + '"]')
  await expect(board).toBeVisible()
  await board.press('Enter')
  await expect(bar.getByRole('button', { name: 'Убрать доску из избранного' })).toBeVisible()
  await page.goBack()
  await saved.press('Enter')
  await expect(page.getByRole('heading', { name: filter.name })).toBeVisible()
  await page.goto(favorites)
  await saved.locator('..').getByRole('button', { name: 'Убрать фильтр из избранного' }).click()
  await expect(saved).toHaveCount(0)
  await board.locator('..').getByRole('button', { name: 'Убрать доску из избранного' }).click()
  await expect(board).toHaveCount(0)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1)
})
