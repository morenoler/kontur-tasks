import { test, expect } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('B2-03 B2-04 B2-05 B2-06: поиск проектов за первой страницей, быстрый переход, архив и возврат в каталог', async ({
  page,
}) => {
  test.setTimeout(85000)
  const { call, root } = await signIn(page)
  const mobile = test.info().project.name === 'mobile'
  const suffix = mobile ? 'M' : 'D'
  const group = 'Склад ' + suffix + ' · выдача'
  const projects: ProjectDetail[] = []
  for (const i of [1, 2, 3, 4]) {
    const key = 'PU' + suffix + i
    projects.push(
      await call<ProjectDetail>('/projects', 'POST', {
        key,
        name: group + ' ' + i,
        kind: 'SOFTWARE',
        template: 'SCRUM',
      }),
    )
  }
  const target = projects[3]!
  const url = '/t/north/projects'
  const rootPath = root + '/projects'
  // Exercise real server pagination and cursor checks without creating 101 projects.
  await page.route(
    (u) => u.pathname === rootPath && u.searchParams.get('limit') === '100',
    async (route) => {
      const next = new URL(route.request().url())
      next.searchParams.set('limit', '2')
      await route.continue({ url: next.toString() })
    },
  )
  await page.goto(url)
  const cards = page.locator('.project-cards')
  const search = page.getByRole('searchbox', { name: 'Название или ключ проекта' })
  const entry = cards.getByRole('link', { name: target.name, exact: true })
  await expect(cards.locator('article')).toHaveCount(2)
  await expect(entry).toHaveCount(0)
  await search.fill(target.key.toLowerCase())
  await expect(entry).toBeVisible()
  await expect(search).toBeFocused()
  await search.fill('несуществующий 50%_')
  await expect(page.getByText('Проектов не найдено', { exact: true })).toBeVisible()
  await expect(search).toBeFocused()
  await search.fill(group.toUpperCase())
  await expect(cards.getByRole('link', { name: projects[0]!.name, exact: true })).toBeVisible()
  expect(new URL(page.url()).searchParams.get('q')).toBe(group.toUpperCase())
  await page.reload()
  await expect(search).toHaveValue(group.toUpperCase())
  await expect(cards.locator('article')).toHaveCount(2)
  const more = page.locator('.projects-page .load-more button')
  await more.click()
  await expect(cards.locator('article')).toHaveCount(4)
  await expect(more).toHaveCount(0)
  await entry.click()
  await expect(page.getByRole('heading', { name: target.name, level: 1 })).toBeVisible()
  await page.goBack()
  await expect(search).toHaveValue(group.toUpperCase())
  await expect(entry).toBeVisible()
  await page.goto('/t/north/home')
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
  await page.keyboard.press('Control+k')
  const commands = page.getByRole('dialog', { name: 'Палитра команд' })
  const command = commands.getByRole('combobox')
  await command.fill('Бэклог ' + target.key)
  await expect(commands.getByRole('option')).toHaveCount(1)
  await command.press('Enter')
  await expect(page).toHaveURL((u) => u.pathname === '/t/north/p/' + target.key + '/backlog')
  await expect(page.getByRole('heading', { name: target.name, level: 1 })).toBeVisible()
  if (mobile) await page.getByRole('button', { name: 'Открыть поиск' }).click()
  const quick = page.getByRole('searchbox', { name: 'Поиск задач и проектов' })
  await quick.fill(group)
  const popup = page.locator('.quick-results')
  await expect(popup.getByRole('link', { name: 'Все найденные проекты' })).toBeVisible()
  await expect(popup.locator('.project-mark')).toHaveCount(3)
  await popup.getByRole('link', { name: 'Все найденные проекты' }).click()
  await expect(search).toHaveValue(group)
  await more.click()
  await expect(entry).toBeVisible()
  await call('/projects/' + target.id + '/archive', 'POST', undefined, target.version)
  await page.reload()
  await search.fill(target.key)
  await expect(page.getByText('Проектов не найдено', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Архив проектов', exact: true }).click()
  await expect(search).toHaveValue('')
  await search.fill(target.key)
  await expect(entry).toBeVisible()
  await page.reload()
  await expect(entry).toBeVisible()
  await expect(search).toHaveValue(target.key)
  expect(new URL(page.url()).searchParams.get('archived')).toBe('true')
  await page.getByRole('searchbox', { name: 'Название или ключ проекта' }).focus()
  await page.locator('.projects-page .searchbox .icon-button').press('Enter')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  expect(new URL(page.url()).searchParams.has('q')).toBe(false)
})
