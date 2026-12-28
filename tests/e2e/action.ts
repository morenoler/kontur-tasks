import { expect, type Page, type Locator } from '@playwright/test'

// A successful command can replace its button. Once focus is verified, send
// Enter to the page and follow the POST independently of the original element.
export async function postWithEnter(page: Page, submit: Locator, suffix: string) {
  await expect(submit).toBeEnabled({ timeout: 15000 })
  await submit.focus({ timeout: 20000 })
  await expect(submit).toBeFocused()
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith(suffix),
      { timeout: 30000 },
    ),
    page.keyboard.press('Enter'),
  ])
  expect(response.status(), 'POST ' + suffix).toBe(200)
  return response
}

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
