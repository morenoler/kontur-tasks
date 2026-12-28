import { test, expect } from '@playwright/test'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { checkPage } from './accessibility.js'
import { button, setup, capture } from './release-fixture.js'

test('P4-01 AC-P4-01 B2-05 A3-04 Q1-08: сверка версий сохраняет чужую связь, мои отметки и черновик после сбоя', async ({
  page,
}) => {
  const { release, set, create, call, dialog } = await setup(page, 'RLS')
  const previous = await release('Предыдущая')
  const mine = await release('Исправление')
  const colleague = await release('Дополнение')
  const issue = await set(await create('Ошибка загрузки'), [previous.id])
  await page.goto('/t/north/i/' + issue.key)
  await button(page, 'Изменить версии').click()
  const field = (label: string) => dialog.getByRole('checkbox', { name: label, exact: true })
  const remove = field('Исправить в · ' + previous.name)
  const add = field('Исправить в · ' + mine.name)
  const detect = field('Обнаружено в · ' + previous.name)
  const extra = field('Обнаружено в · ' + colleague.name)
  await remove.uncheck()
  await add.check()
  await detect.check()
  const save = button(dialog, 'Сохранить')
  // Apply a real concurrent update after the form sends the original revision.
  await page.route(
    '**/issues/' + issue.id + '/releases',
    async (r) => {
      await set(issue, [previous.id], [colleague.id])
      await r.continue()
    },
    { times: 1 },
  )
  await save.click()
  const reload = button(dialog, 'Обновить')
  await expect(reload).toBeVisible()
  await expect(save).toBeDisabled()
  let offline = true
  await page.route('**/issues/by-key/' + issue.key, (r) => (offline ? r.abort('failed') : r.continue()))
  const response = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/issues/by-key/' + issue.key))
  await reload.click()
  await response
  await expect(dialog.locator('.problem[role="alert"]')).toBeVisible()
  await expect(add).toBeChecked()
  await expect(detect).toBeChecked()
  await expect(remove).not.toBeChecked()
  offline = false
  await reload.focus()
  await page.keyboard.press('Enter')
  await expect(extra).toBeChecked()
  await expect(add).toBeChecked()
  await expect(detect).toBeChecked()
  await expect(remove).not.toBeChecked()
  await expect(dialog.getByRole('status')).toContainText('Ваших изменений · 3')
  await expect(dialog.getByRole('status')).toBeFocused()
  await page.keyboard.press('Tab')
  const details = dialog.locator('.release-reconciled details')
  await expect(details.locator('summary')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(details.locator('li')).toHaveCount(4)
  await expect(details.locator('li').first()).toContainText(colleague.name)
  await expect(details).toContainText('Убрать · Исправить в · ' + previous.name)
  await page.keyboard.press('Enter')
  await expect(save).toBeEnabled()
  expect((await call<IssueDetail>('/issues/' + issue.id)).version).toBe(issue.version + 1)
  await checkPage(page)
  await capture(page, 'review-release-links')
  await save.click()
  await expect(dialog).toHaveCount(0)
  const saved = await call<IssueDetail>('/issues/' + issue.id)
  expect(saved.version).toBe(issue.version + 2)
  expect(saved.releases.fix.map((r) => r.id)).toEqual([mine.id])
  expect(saved.releases.affects.map((r) => r.id).sort()).toEqual([colleague.id, previous.id].sort())
})

test('P4-03 B2-05: сверка версий при архивировании не отбрасывает другие правки и требует решения', async ({
  page,
}) => {
  const { release, create, call, dialog } = await setup(page, 'RIA')
  const version = await release('Закрытый этап')
  const current = await release('Ближайший выпуск')
  const issue = await create('Архивирование во время выбора')
  await page.goto('/t/north/i/' + issue.key)
  await button(page, 'Изменить версии').click()
  const archive = dialog.getByLabel('Исправить в · ' + version.name)
  const keep = dialog.getByLabel('Обнаружено в · ' + current.name)
  await archive.check()
  await keep.check()
  const save = button(dialog, 'Сохранить')
  await page.route(
    '**/issues/' + issue.id + '/releases',
    async (r) => {
      await call('/releases/' + version.id + '/archive', 'POST', {}, version.version)
      await r.continue()
    },
    { times: 1 },
  )
  await save.click()
  await button(dialog, 'Обновить').click()
  await expect(save).toBeDisabled()
  const blocked = dialog.getByRole('alert')
  await expect(blocked).toContainText('Недоступных изменений · 1')
  await expect(blocked).toContainText('Исправить в · ' + version.name)
  await expect(keep).toBeChecked()
  await capture(page, 'archived-release-link')
  expect((await call<IssueDetail>('/issues/' + issue.id)).version).toBe(issue.version)
  await button(dialog, 'Отменить недоступные изменения').click()
  await expect(blocked).toHaveCount(0)
  await expect(keep).toBeChecked()
  await expect(save).toBeEnabled()
  await save.click()
  await expect(dialog).toHaveCount(0)
  const saved = await call<IssueDetail>('/issues/' + issue.id)
  expect(saved.version).toBe(issue.version + 1)
  expect(saved.releases.affects.map((r) => r.id)).toEqual([current.id])
  expect(saved.releases.fix).toEqual([])
})

test('P4-01 B1-05 B2-05: сверка версий не оставляет карточку или её черновик на экране после потери доступа', async ({
  page,
}) => {
  const { release, create, dialog } = await setup(page, 'RAC')
  const version = await release('Скрытая версия')
  const issue = await create('Закрытая задача')
  await page.goto('/t/north/i/' + issue.key)
  await button(page, 'Изменить версии').click()
  const input = dialog.getByLabel('Исправить в · ' + version.name)
  await input.check()
  await page.route('**/issues/by-key/' + issue.key, (r) =>
    r.fulfill({ status: 403, json: { code: 'FORBIDDEN', status: 403 } }),
  )
  await page.clock.setFixedTime(new Date(Date.now() + 120000))
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('main .problem')).toBeVisible()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('main')).not.toContainText(issue.summary)
  await expect(page.locator('main')).not.toContainText(version.name)
  await page.route('**/issues/by-key/' + issue.key, (r) => r.abort('failed'))
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('main .problem')).toContainText('Не удалось связаться')
  await expect(page.locator('main')).not.toContainText(issue.summary)
  await expect(dialog).toHaveCount(0)
  await page.unroute('**/issues/by-key/' + issue.key)
  const fresh = page.waitForResponse((r) => r.url().endsWith('/issues/by-key/' + issue.key))
  await button(page, 'Повторить').click()
  expect((await fresh).status()).toBe(200)
  await expect(page.locator('main')).toContainText(issue.summary)
  await button(page, 'Изменить версии').click()
  await expect(input).not.toBeChecked()
})
