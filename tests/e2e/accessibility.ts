import { expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'

export async function checkAccessibility(page: Page) {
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
  const screen = await page.evaluate(
    () => location.pathname + (document.querySelector('dialog[open]') ? ' (dialog)' : ''),
  )
  expect.soft(violations, screen).toEqual([])
}

export async function checkPage(page: Page) {
  await checkAccessibility(page)
  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('main, dialog[open]')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.tagName, el.clientWidth, el.scrollWidth]),
  )
  expect.soft(overflow, new URL(page.url()).pathname).toEqual([])
}
