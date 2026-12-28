import { expect, test, type Page, type Locator } from '@playwright/test'
import type { Member, ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { Page as ResultPage } from '../../packages/contracts/src/client.js'
import { origin, signIn } from './m1-api.js'

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const toggle = (root: Page, name: string) => root.getByRole('button', { name: new RegExp('^' + name) })
async function setup(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Выдача заказов ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const team = await call<ResultPage<Member>>('/members')
  const members = [
    { user_id: me.user.id, role: 'project_admin' },
    ...['ivan', 'elena'].map((name) => ({
      user_id: team.data.find((m) => m.email === name + '@north.test')!.user_id,
      role: name === 'ivan' ? 'member' : 'viewer',
    })),
  ]
  await call('/projects/' + project.id + '/members', 'PUT', { members }, project.version)
  const issue = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types.find((item) => item.code === 'TASK')!.id,
    summary: 'Перенести выдачу в отдельное окно',
  })
  return { call, project, issue, address: '/t/north/i/' + issue.key }
}

test('W2-04 X1-07: наблюдение, счётчик голосов в другом сеансе и сообщение без перезагрузки', async ({
  page,
  browser,
}) => {
  const { address, call, issue } = await setup(page, 'WCH')
  const other = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await signIn(other, 'elena@north.test')
    await Promise.all([page.goto(address), other.goto(address)])
    await expect(button(other, 'Наблюдать')).toBeVisible()
    await expect(toggle(other, 'Голосовать')).toHaveCount(0)
    await button(other, 'Наблюдать').press('Enter')
    await expect(button(other, 'Не наблюдать')).toHaveAttribute('aria-pressed', 'true')
    await toggle(page, 'Голосовать').press('Enter')
    await expect(toggle(page, 'Снять голос')).toHaveAttribute('aria-pressed', 'true')
    await expect(other.getByText('Голосов · 1', { exact: true })).toBeVisible()
    await toggle(page, 'Снять голос').click()
    await expect(other.getByText('Голосов · 0', { exact: true })).toBeVisible()
    await call('/issues/' + issue.id + '/comments', 'POST', { body: 'Окно доступно', visibility: 'SHARED' })
    await button(other, 'Уведомления').click()
    const notice = other.locator('.notification-entry').filter({ hasText: issue.key })
    await expect(notice).toContainText('под наблюдением')
    await expect(notice).toHaveCount(1)
    await other.keyboard.press('Escape')
    await button(other, 'Не наблюдать').click()
    await expect(button(other, 'Наблюдать')).toHaveAttribute('aria-pressed', 'false')
    await other.reload()
    await expect(button(other, 'Наблюдать')).toHaveAttribute('aria-pressed', 'false')
    expect(await other.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(
      1,
    )
    await page.screenshot({ path: test.info().outputPath('issue-activity.png'), animations: 'disabled' })
  } finally {
    await other.close()
  }
})

test('W2-04 X1-07: настройка получателей по событию и уведомление автора задачи', async ({
  page,
  browser,
}) => {
  const { project, issue, call: admin } = await setup(page, 'MSG')
  await page.goto('/t/north/p/' + project.key + '/settings')
  const open = button(page, 'Настроить получателей')
  await open.click()
  const dialog = page.getByRole('dialog', { name: 'Уведомления проекта' })
  const event = dialog.getByRole('group', { name: 'Комментарии', exact: true })
  const creator = event.getByRole('checkbox', { name: 'Автор задачи', exact: true })
  await creator.check()
  await event.getByRole('checkbox', { name: 'Участники обсуждения', exact: true }).check()
  expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('project-recipients.png'), animations: 'disabled' })
  const projectUrl = '/projects/' + project.id
  const current = await admin<ProjectDetail>(projectUrl)
  await admin(projectUrl, 'PATCH', { notifications: { COMMENTED: ['REPORTER'] } }, current.version)
  await button(dialog, 'Совместить с моими изменениями').click()
  const reporter = event.getByRole('checkbox', { name: 'Заявитель', exact: true })
  await expect(reporter).toBeChecked()
  await expect(creator).toBeChecked()
  await button(dialog, 'Сохранить').press('Enter')
  await expect(dialog).toBeHidden()
  await page.reload()
  await open.click()
  await expect(reporter).toBeChecked()
  await expect(creator).toBeChecked()
  await button(dialog, 'Отмена').click()
  const other = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const { call } = await signIn(other, 'ivan@north.test')
    await call('/issues/' + issue.id + '/comments', 'POST', { body: 'Можно проверять', visibility: 'SHARED' })
    await button(page, 'Уведомления').click()
    await expect(page.locator('.notification-entry').filter({ hasText: issue.key })).toContainText(
      'задачу в проекте',
    )
  } finally {
    await other.close()
  }
})
