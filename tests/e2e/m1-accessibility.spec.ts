import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
import { signIn } from './m1-api.js'
async function check(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished),
    )
  })
  const report = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const violations = report.violations.map((v) => ({
    rule: v.id,
    nodes: v.nodes.map((n) => ({ element: n.target, why: n.failureSummary })),
  }))
  expect(violations).toEqual([])
}
test('Q1-08 B2-05: login and workspace present accessible names, contrast and focus without horizontal overflow', async ({
  page,
}) => {
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: 'Вход в рабочее пространство' })).toBeVisible()
  await check(page)
  await signIn(page)
  await expect(
    page.getByRole('main').getByRole('button', { name: 'Создать проект', exact: true }).first(),
  ).toBeVisible()
  await check(page)
  const trigger = page.getByRole('main').getByRole('button', { name: 'Создать проект', exact: true }).first()
  await trigger.focus()
  await trigger.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Создать проект' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('textbox', { name: /^Название проекта/ })).toBeFocused()
  await check(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  // At 200% zoom a 1440px screen has a layout viewport of 720 CSS pixels.
  for (const width of [1920, 720, 360]) {
    await page.setViewportSize({ width, height: 800 })
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      )
      .toBeLessThanOrEqual(1)
  }
})
