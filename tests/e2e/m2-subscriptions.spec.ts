import { expect, test, type Page, type Locator } from '@playwright/test'
import type { Member, ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { origin, signIn } from './m1-api.js'
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
test('W4-06 AC-W4-02: владелец делится фильтром, получатель открывает дайджест и теряет доступ после отзыва', async ({
  page,
  browser,
}) => {
  const { call, me } = await signIn(page)
  const mobile = test.info().project.name === 'mobile'
  const key = mobile ? 'DIGM' : 'DIGD'
  const name = 'Платежи · ' + key
  const p = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const team = await call<{ data: Member[] }>('/members')
  const ivan = team.data.find((u) => u.email === 'ivan@north.test')!
  const members = [
    { user_id: me.user.id, role: 'project_admin' },
    { user_id: ivan.user_id, role: 'viewer' },
  ]
  await call('/projects/' + p.id + '/members', 'PUT', { members }, p.version)
  const card = await call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
    type_id: p.types.find((x) => x.level === 0)!.id,
    summary: 'Закрыть отчёт по возвратам',
  })
  const filter = await call<{ id: string }>('/filters', 'POST', {
    name,
    jql: 'project=' + key,
    columns: ['key', 'summary'],
  })
  const link = '/t/north/search?filter_id=' + filter.id
  await page.goto(link, { waitUntil: 'domcontentloaded' })
  const ownerDialog = page.getByRole('dialog')
  await button(page, 'Доступ к фильтру').click()
  await expect(ownerDialog).toBeVisible()
  await expect(ownerDialog.getByText('Фильтр доступен только вам')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('filter-share.png'), animations: 'disabled' })
  await ownerDialog.getByRole('combobox', { name: 'Участник', exact: true }).selectOption(ivan.user_id)
  const add = button(ownerDialog, 'Добавить')
  await expect(add).toBeEnabled()
  await add.press('Enter')
  await expect(ownerDialog.getByLabel('Доступ к фильтру · ' + ivan.name)).toHaveValue('VIEW')
  const share = button(ownerDialog, 'Сохранить доступ')
  // The grant list may be refetching while the member selection is already
  // shown. A keyboard press on a disabled submit button is discarded.
  await expect(share).toBeEnabled()
  await share.click()
  await expect(ownerDialog).toHaveCount(0)
  await expect(button(page, 'Подписки')).toBeVisible()
  const other = await browser.newPage({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: process.env.KONTUR_BROWSER !== 'firefox' && mobile,
    hasTouch: mobile,
  })
  try {
    await signIn(other, ivan.email)
    await other.goto(link, { waitUntil: 'domcontentloaded' })
    await expect(other.getByRole('heading', { name })).toBeVisible()
    await expect(button(other, 'Доступ к фильтру')).toHaveCount(0)
    await expect(button(other, 'Изменить фильтр')).toHaveCount(0)
    await expect(button(other, 'Сохранить фильтр')).toBeVisible()
    await button(other, 'Подписки').click()
    const dialog = other.getByRole('dialog')
    await button(dialog, 'Ежедневно').press('Enter')
    await dialog.getByLabel('Часовой пояс').fill('Asia/Kathmandu')
    await dialog.getByLabel('Время', { exact: true }).fill('08:30')
    await expect(button(dialog, 'Создать подписку')).toBeEnabled()
    await button(dialog, 'Создать подписку').press('Enter')
    await expect(dialog.getByText('Я · 08:30')).toBeVisible()
    await expect(dialog.getByText('Ежедневно · Asia/Kathmandu')).toBeVisible()
    await other.screenshot({ path: test.info().outputPath('schedule.png'), animations: 'disabled' })
    await other.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await button(other, 'Дайджесты').click()
    await dialog.getByRole('button', { name: new RegExp(name) }).click()
    await expect(dialog.getByRole('link', { name: new RegExp(card.key) })).toContainText(card.summary)
    await expect(dialog.getByRole('link', { name: 'Открыть весь фильтр' })).toHaveAttribute('href', link)
    expect(
      await other.evaluate(() =>
        Math.max(
          ...[document.documentElement, ...document.querySelectorAll('dialog[open]')].map(
            (e) => e.scrollWidth - e.clientWidth,
          ),
        ),
      ),
    ).toBeLessThanOrEqual(1)
    await other.screenshot({ path: test.info().outputPath('digest.png'), animations: 'disabled' })
    await page.bringToFront()
    await button(page, 'Доступ к фильтру').click()
    await button(ownerDialog, 'Отозвать · ' + ivan.name).click()
    await expect(ownerDialog.getByText(/удалены подписки/)).toBeVisible()
    await expect(share).toBeEnabled()
    await share.press('Enter')
    await expect(ownerDialog).toHaveCount(0)
    // The digest and the saved search both refetch on revocation. The two
    // failures may briefly coexist until the search unmounts the dialog.
    await expect(dialog).toHaveCount(0, { timeout: 10000 })
    await expect(other.getByRole('main').getByRole('alert')).toContainText(
      'Страница не найдена или доступ к ней закрыт',
      { timeout: 10000 },
    )
    await expect(other.getByText(card.summary)).toHaveCount(0)
  } finally {
    await other.close()
  }
})
