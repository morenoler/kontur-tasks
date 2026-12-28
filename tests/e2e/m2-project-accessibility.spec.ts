import { test, expect, type Page } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { checkAccessibility } from './accessibility.js'
import { signIn } from './m1-api.js'

async function checkPage(page: Page) {
  await checkAccessibility(page)
  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('main, dialog[open]')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.tagName, el.clientWidth, el.scrollWidth]),
  )
  expect.soft(overflow, new URL(page.url()).pathname).toEqual([])
}

test('Q1-08 B2-03 B2-05: доступность каталога, бэклога, меню разделов и отчётов с узким окном', async ({
  page,
}) => {
  test.setTimeout(105000)
  const { call } = await signIn(page)
  const mobile = test.info().project.name === 'mobile'
  const key = mobile ? 'UAXM' : 'UAXD'
  const name = 'Расписание отгрузок и поставок интернет-магазина ' + key
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name,
    kind: 'SOFTWARE',
    template: 'SCRUM',
  })
  await call('/projects/' + project.id + '/issues', 'POST', {
    summary: 'Согласовать время получения товаров с поставщиком',
    type_id: project.types.find((item) => item.level === 0)!.id,
  })
  // At 200% page zoom a 1440px desktop window has 720 CSS pixels of room.
  await page.setViewportSize({ width: mobile ? 360 : 720, height: mobile ? 800 : 450 })
  await page.goto('/t/north/projects?q=' + key)
  const card = page.locator('.project-cards').getByRole('link', { name, exact: true })
  await expect(card).toBeVisible()
  const hint = await page.getByRole('searchbox', { name: 'Название или ключ проекта' }).evaluate((el) => {
    const style = getComputedStyle(el, '::placeholder')
    const sample = document.createElement('span')
    sample.className = 'muted'
    document.body.append(sample)
    const same = style.color === getComputedStyle(sample).color
    sample.remove()
    return { same, opacity: style.opacity }
  })
  expect.soft(hint).toEqual({ same: true, opacity: '1' })
  await checkPage(page)
  await card.press('Enter')
  const nav = page.getByRole('navigation', { name: 'Разделы проекта' })
  const link = nav.getByRole('link', { name: 'Бэклог' })
  await link.press('Enter')
  await expect(page.locator('.board-card')).toHaveCount(1)
  await checkPage(page)
  const all = page.getByRole('button', { name: 'Все разделы проекта' })
  await all.press('Enter')
  const picker = page.getByRole('dialog', { name: 'Все разделы проекта' })
  await expect(picker.getByRole('link', { name: 'Бэклог' })).toBeFocused()
  await checkPage(page)
  await picker.getByRole('link', { name: 'Отчёты' }).press('Enter')
  await expect(page.locator('.report-result')).toBeVisible()
  await checkPage(page)
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: 'Палитра команд' })
  await palette.getByRole('combobox').fill('Бэклог ' + key)
  await expect(palette.getByRole('option')).toHaveCount(1)
  await checkPage(page)
  await page.keyboard.press('Escape')
  await expect(palette).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Отчёты' })).toBeFocused()
})
