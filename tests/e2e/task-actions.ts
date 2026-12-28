import { expect, test, type Page } from '@playwright/test'
import type { IssueDetail, Transition } from '../../packages/contracts/src/types.js'

export async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const overflow = await page.evaluate(() => {
    const elements = [
      document.documentElement,
      ...document.querySelectorAll('dialog[open],.main-content,.page'),
    ]
    return elements.map((element) => element.scrollWidth - element.clientWidth)
  })
  expect(Math.max(...overflow), 'Страница и диалоги должны помещаться по ширине').toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    animations: 'disabled',
    fullPage: true,
  })
}

export async function transition(page: Page, candidates: Transition[], code: string, issueKey: string) {
  const item = candidates.find(({ to_status }) => to_status.code === code)!
  const change = page.getByRole('button', { name: new RegExp('^Изменить статус · ' + issueKey) }).first()
  await expect(change).toBeEnabled()
  await change.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Изменить статус', exact: true })
  await expect(dialog).toBeVisible()
  if (candidates.length > 1)
    await dialog.getByLabel('Переход', { exact: false }).first().selectOption(item.id)
  const submit = dialog.getByRole('button', { name: 'Изменить статус', exact: true })
  const options = item.fields.resolution_id?.options
  if (options) {
    await submit.press('Enter')
    await expect(dialog.getByRole('alert')).toContainText('Укажите причину завершения')
    await capture(page, 'resolution')
    await dialog
      .locator('select[name="resolution_id"]')
      .selectOption(options.find(({ code }) => code === 'FIXED')!.id)
  }
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/transitions'),
    ),
    submit.press('Enter'),
  ])
  expect(response.status()).toBe(200)
  await expect(dialog).toHaveCount(0)
  return response.json() as Promise<IssueDetail>
}
