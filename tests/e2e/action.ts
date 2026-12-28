import { expect, type Page, type Locator } from '@playwright/test'

export async function action(page: Page, submit: Locator, method: string, suffix: string, status = 200) {
  await expect(submit).toBeEnabled()
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === method && new URL(r.url()).pathname.endsWith(suffix),
      { timeout: 20000 },
    ),
    submit.click({ timeout: 15000 }),
  ])
  expect(res.status(), method + ' ' + suffix).toBe(status)
  return res
}
