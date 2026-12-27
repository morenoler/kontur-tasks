import { expect, test, type Locator, type Page } from '@playwright/test'
import type { ProjectDetail, IssueDetail, Member, Transition } from '../../packages/contracts/src/types.js'
import type { Page as ResultPage } from '../../packages/contracts/src/client.js'
import type { Approval, VoteResult } from '../../packages/contracts/src/approvals.js'
import { origin, signIn } from './m1-api.js'

const button = (root: Locator | Page, name: string) => root.getByRole('button', { name, exact: true })
test('B3-03 W3-04 AC-W3-04: согласование двумя из трёх, приглашение наблюдателя и отказ в новом раунде', async ({
  page,
  browser,
}) => {
  const { call, me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'APRM' : 'APRD'
  const p = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Утверждение ' + key,
    template: 'STANDARD',
    kind: 'SOFTWARE',
  })
  const team = await call<ResultPage<Member>>('/members')
  const members = [
    { user_id: me.user.id, role: 'project_admin' },
    ...['ivan', 'elena'].map((name) => ({
      user_id: team.data.find((m) => m.email === name + '@north.test')!.user_id,
      role: 'viewer',
    })),
  ]
  await call('/projects/' + p.id + '/members', 'PUT', { members }, p.version)
  await page.goto('/t/north/p/' + key + '/settings')
  await button(page, 'Настроить процесс').click()
  const dialog = page.getByRole('dialog', { name: 'Рабочий процесс' })
  await button(dialog, 'Создать черновик').click()
  await button(dialog, 'Согласования').click({ timeout: 3000 })
  await dialog.getByLabel('Статус согласования').selectOption({ label: 'Проверка' })
  await button(dialog, 'Добавить согласование').click()
  for (const name of ['Анна', 'Иван', 'Елена'])
    await dialog.getByLabel('Согласующий ' + name, { exact: true }).check()
  await dialog.getByLabel('Как принимается решение').selectOption('QUORUM')
  await dialog.getByLabel('Число голосов').selectOption('2')
  await dialog.getByLabel('При согласовании', { exact: true }).selectOption('REVIEW_DONE')
  await dialog.getByLabel('При отказе', { exact: true }).selectOption('REVIEW_DOING')
  await dialog.getByLabel('Резолюция при согласовании').selectOption(p.resolutions[0]!.id)
  expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('approval-rule.png'), animations: 'disabled' })
  await button(dialog, 'Сохранить и проверить').click()
  await expect(dialog.getByText('Ошибок нет', { exact: true })).toBeVisible()
  await button(dialog, 'Опубликовать').click()
  await button(page.getByRole('dialog', { name: 'Опубликовать процесс?' }), 'Подтвердить публикацию').click()
  await expect(dialog).toBeHidden()
  const created = await call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
    summary: 'Запуск',
    type_id: p.types.find((t) => t.code === 'TASK')!.id,
  })
  const address = '/t/north/i/' + created.key
  const path = '/issues/' + created.id
  const move = async (issue: IssueDetail, code: string) => {
    const { data } = await call<ResultPage<Transition>>(path + '/transitions')
    const transition_id = data.find((t) => t.code === code)!.id
    return call<IssueDetail>(path + '/transitions', 'POST', { transition_id, fields: {} }, issue.version)
  }
  await move(await move(created, 'TODO_DOING'), 'DOING_REVIEW')
  const colleague = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  const panel = (client: Page) => client.getByRole('region', { name: 'Согласование', exact: true })
  async function vote(client: Page, decision: 'Согласовать' | 'Отклонить', comment: string) {
    await button(panel(client), decision).click()
    const confirm = client.getByRole('dialog', { name: decision + ' задачу?' })
    await confirm.getByLabel('Комментарий к решению').fill(comment)
    const [response] = await Promise.all([
      client.waitForResponse((r) => r.url().endsWith('/votes') && r.request().method() === 'POST'),
      button(confirm, 'Подтвердить решение').press('Enter'),
    ])
    expect(response.status()).toBe(200)
    await expect(confirm).toBeHidden()
    return (await response.json()) as VoteResult
  }
  try {
    await signIn(colleague, 'ivan@north.test')
    await Promise.all([page.goto(address), colleague.goto(address)])
    await expect(panel(page)).toContainText('0 из 2')
    await expect(panel(colleague)).toContainText('0 из 2')
    expect(await panel(colleague).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
    await colleague.screenshot({
      path: test.info().outputPath('approval-request.png'),
      animations: 'disabled',
    })
    const first = await vote(colleague, 'Согласовать', 'Проверил смету')
    expect(first.approval.state).toBe('OPEN')
    await expect(button(panel(colleague), 'Согласовать')).toHaveCount(0)
    await expect(panel(page)).toContainText('1 из 2')
    await expect(panel(page)).toContainText('Проверил смету')
    const final = await vote(page, 'Согласовать', 'Запуск разрешён')
    expect(final.approval.state).toBe('APPROVED')
    const completed = await call<IssueDetail>(path)
    expect(completed.status.code).toBe('DONE')
    await move(await move(await move(completed, 'DONE_TODO'), 'TODO_DOING'), 'DOING_REVIEW')
    await expect(panel(colleague)).toContainText('Раунд 2')
    const rejected = await vote(colleague, 'Отклонить', 'Изменился бюджет')
    expect(rejected.approval.state).toBe('REJECTED')
    expect((await call<IssueDetail>(path)).status.code).toBe('DOING')
    const { data } = await call<ResultPage<Approval>>(path + '/approvals')
    expect(data.map((row) => row.state)).toEqual(['REJECTED', 'APPROVED'])
  } finally {
    await colleague.context().close()
  }
})
