import { test, expect, type Locator, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'
const button = (owner: Page | Locator, name: string) => owner.getByRole('button', { name, exact: true })
async function openWorklog(page: Page) {
  // Related issues and files can expand above this tab as they arrive.
  const tab = button(page, 'Время')
  await tab.press('Enter')
  await expect(tab).toHaveAttribute('aria-pressed', 'true')
}
async function setup(page: Page, code: string) {
  const session = await signIn(page)
  const key = code + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Работа ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const issue = await session.call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types[0]!.id,
    summary: 'Выверить остатки',
    remaining_seconds: 28800,
    original_seconds: 28800,
  })
  await page.goto('/t/north/i/' + issue.key, { waitUntil: 'domcontentloaded' })
  await openWorklog(page)
  return {
    ...session,
    issue,
    area: page.getByRole('region', { name: 'Журнал работы' }),
    dialog: page.getByRole('dialog'),
  }
}

test('W2-05 AC-W2-02: время в карточке, исправление длительности и сохранение остатка при удалении', async ({
  page,
}) => {
  const { area, dialog } = await setup(page, 'WT')
  await button(area, 'Учесть время').press('Enter')
  const time = dialog.getByLabel('Затрачено', { exact: true })
  await time.fill('0')
  await button(dialog, 'Добавить запись').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await time.fill('3ч')
  await dialog.getByLabel('Описание работы').fill('Проверил склад')
  await expect(dialog.getByRole('status')).toContainText('5ч')
  await button(dialog, 'Добавить запись').click()
  await expect(dialog).toHaveCount(0)
  await expect(area).toContainText('Проверил склад')
  await expect(area.getByTestId('spent')).toHaveText('3ч')
  await expect(area.getByTestId('remaining')).toHaveText('5ч')
  await button(area, 'Исправить запись').click()
  await time.fill('120')
  await expect(dialog.getByRole('status')).toContainText('6ч')
  await button(dialog, 'Сохранить').click()
  await expect(area.getByTestId('spent')).toHaveText('2ч')
  await expect(area.getByTestId('remaining')).toHaveText('6ч')
  await page.screenshot({ path: test.info().outputPath('worklogs.png'), fullPage: true })
  await button(area, 'Удалить запись').click()
  await dialog.getByLabel('Остаток времени').selectOption('KEEP')
  await button(dialog, 'Удалить').click()
  await expect(area.getByTestId('spent')).toHaveText('0м')
  await expect(area.getByTestId('remaining')).toHaveText('6ч')
  await expect(area).not.toContainText('Проверил склад')
  await button(page, 'История').click()
  await expect(page.getByText('изменил журнал работы', { exact: false })).toHaveCount(3)
})
test('W2-05 A3-04: при одновременной правке сохраняется введённая длительность и видна новая версия', async ({
  page,
}) => {
  const { area, dialog, call, issue } = await setup(page, 'WTC')
  const work = await call<{ id: string }>(
    '/issues/' + issue.id + '/worklogs',
    'POST',
    { started_at: '2026-11-26T18:00:00Z', seconds: 3600, remaining_mode: 'AUTO' },
    1,
  )
  await page.reload()
  await openWorklog(page)
  await button(area, 'Исправить запись').click()
  const time = dialog.getByLabel('Затрачено', { exact: true })
  await time.fill('2ч 15м')
  await call(
    '/worklogs/' + work.id,
    'PATCH',
    { seconds: 5400, remaining_mode: 'AUTO', note: 'Новые сведения' },
    1,
  )
  await button(dialog, 'Сохранить').click()
  await expect(dialog.getByRole('alert')).toContainText('1ч 30м')
  await expect(time).toHaveValue('2ч 15м')
  await expect(dialog).toContainText('Новые сведения')
  await button(dialog, 'Сохранить мою версию').click()
  await expect(area.getByTestId('spent')).toHaveText('2ч 15м')
  await expect(area.getByTestId('remaining')).toHaveText('5ч 45м')
  await expect(area).toContainText('Новые сведения')
})

test('W2-05: ручной остаток и сохранение времени коллеги при изменении только описания', async ({ page }) => {
  const { area, dialog, call, issue } = await setup(page, 'WTN')
  await button(area, 'Учесть время').click()
  await dialog.getByLabel('Затрачено', { exact: true }).fill('1ч')
  await dialog.getByLabel('Остаток времени').selectOption('SET')
  await dialog.getByLabel('Новый остаток').fill('4ч')
  await button(dialog, 'Добавить запись').click()
  await expect(area.getByTestId('remaining')).toHaveText('4ч')
  const { data } = await call<{ data: { id: string }[] }>('/issues/' + issue.id + '/worklogs')
  await button(area, 'Исправить запись').click()
  await dialog.getByLabel('Описание работы').fill('Пересчёт статистики')
  await call('/worklogs/' + data[0]!.id, 'PATCH', { seconds: 7200, remaining_mode: 'AUTO' }, 1)
  await button(dialog, 'Сохранить').click()
  await expect(dialog.getByRole('alert')).toContainText('2ч')
  await expect(dialog.getByRole('status')).toContainText('3ч')
  await button(dialog, 'Сохранить мою версию').click()
  await expect(area.getByTestId('spent')).toHaveText('2ч')
  await expect(area.getByTestId('remaining')).toHaveText('3ч')
  await expect(area).toContainText('Пересчёт статистики')
})
