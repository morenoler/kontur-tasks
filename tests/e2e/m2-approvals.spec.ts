import type { FormInfo } from '../../packages/contracts/src/forms.js'
import type { ViewItems } from '../../packages/contracts/src/views.js'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { ProjectDetail, IssueDetail, Member, Transition } from '../../packages/contracts/src/types.js'
import type { Page as ResultPage } from '../../packages/contracts/src/client.js'
import type { Approval, VoteResult } from '../../packages/contracts/src/approvals.js'
import { origin, signIn } from './m1-api.js'

const button = (root: Locator | Page, name: string) => root.getByRole('button', { name, exact: true })

async function reviewProject(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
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
  if (prefix === 'APR')
    await page.screenshot({ path: test.info().outputPath('approval-rule.png'), animations: 'disabled' })
  await button(dialog, 'Сохранить и проверить').click()
  await expect(dialog.getByText('Ошибок нет', { exact: true })).toBeVisible()
  await button(dialog, 'Опубликовать').click()
  await button(page.getByRole('dialog', { name: 'Опубликовать процесс?' }), 'Подтвердить публикацию').click()
  await expect(dialog).toBeHidden()

  const move = async (issue: IssueDetail, code: string) => {
    const path = '/issues/' + issue.id
    const { data } = await call<ResultPage<Transition>>(path + '/transitions')
    const transition_id = data.find((t) => t.code === code)!.id
    return call<IssueDetail>(path + '/transitions', 'POST', { transition_id, fields: {} }, issue.version)
  }

  return { call, me, key, p, move }
}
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

test('B3-03 W3-04 AC-W3-04: согласование двумя из трёх, приглашение наблюдателя и отказ в новом раунде', async ({
  page,
  browser,
}) => {
  const { call, key: projectKey, p, move } = await reviewProject(page, 'APR')
  const created = await call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
    summary: 'Запуск',
    type_id: p.types.find((t) => t.code === 'TASK')!.id,
  })
  expect(created.key).toBe(projectKey + '-1')
  const address = '/t/north/i/' + created.key
  const path = '/issues/' + created.id
  await move(await move(created, 'TODO_DOING'), 'DOING_REVIEW')
  const colleague = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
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

test('AC-Q2-02: заявка на баннер от формы до макета и двух независимых раундов согласования', async ({
  page,
  browser,
}) => {
  const { call, me, p, key, move } = await reviewProject(page, 'DSG')
  const tenant = me.tenants.find((t) => t.slug === 'north')!.id
  const draft = await call<FormInfo>('/forms', 'POST', {
    title: 'Заявка на баннер',
    mode: 'MEMBERS',
    project_id: p.id,
    type_id: p.types.find((t) => t.code === 'TASK')!.id,
    questions: [
      { key: 'subject', target: 'summary', required: true, label: 'Что нарисовать?' },
      { key: 'begin', target: 'start_date', required: true, label: 'Начало работ' },
      { key: 'finish', target: 'due_date', required: true, label: 'Крайний срок' },
    ],
  })
  await call('/forms/' + draft.id + '/publish', 'POST', {}, draft.version)
  const summary = 'Баннер для выставки'
  await page.goto('/forms/' + tenant + '/' + draft.id)
  await page.getByLabel('Что нарисовать?').fill(summary)
  await page.getByLabel('Начало работ').fill('2027-01-30')
  await page.getByLabel('Крайний срок').fill('2027-02-02')
  await button(page, 'Отправить заявку').click()
  await expect(page.getByRole('heading', { name: 'Заявка принята' })).toBeVisible()

  const items = (kind: string) => call<ViewItems>('/projects/' + p.id + '/view-items?kind=' + kind)
  const created = await items('LIST')
  expect(created.total).toBe(1)
  const issue = created.data[0]!
  expect(issue).toMatchObject({ key: key + '-1', summary, start_date: '2027-01-30', due_date: '2027-02-02' })
  const path = '/issues/' + issue.id
  await page.goto('/t/north/p/' + key + '/calendar')
  await page.getByLabel('Перейти к дате').fill('2027-01-30')
  await page
    .locator('[data-issue="' + issue.key + '"] .strip-body')
    .first()
    .click()
  await button(page, 'На день вперёд').click()
  await button(page, 'На день вперёд').click()
  await button(page, 'Сохранить даты').click()
  await expect(page.getByRole('dialog')).toBeHidden()
  const checkViews = async () => {
    for (const kind of ['LIST', 'TIMELINE', 'CALENDAR', 'SUMMARY']) {
      const result = await items(kind)
      expect(result.total).toBe(1)
      expect(result.data[0]).toMatchObject({
        id: issue.id,
        key: issue.key,
        summary,
        start_date: '2027-02-01',
        due_date: '2027-02-04',
      })
    }
  }
  await checkViews()
  const address = '/t/north/i/' + issue.key
  await page.goto(address)
  const files = page.getByRole('region', { name: 'Вложения', exact: true })
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(files, 'Добавить файлы').click(),
  ])
  const banner = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 600
    canvas.height = 200
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#173374'
    ctx.fillRect(0, 0, 600, 200)
    ctx.fillStyle = 'white'
    ctx.font = 'bold 48px sans-serif'
    ctx.fillText('Выставка 2027', 50, 110)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  await picker.setFiles({ name: 'Баннер.png', mimeType: 'image/png', buffer: Buffer.from(banner, 'base64') })
  await expect(button(files, 'Скачать · Баннер.png')).toBeVisible()
  await move(await move(await call<IssueDetail>(path), 'TODO_DOING'), 'DOING_REVIEW')
  const other = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await signIn(other, 'ivan@north.test')
    await other.goto(address)
    await expect(panel(other)).toContainText('Раунд 1')
    const rejected = await vote(other, 'Отклонить', 'Уточнить дату выставки')
    expect(rejected.approval.state).toBe('REJECTED')
    const returned = await call<IssueDetail>(path)
    expect(returned.status.code).toBe('DOING')
    await move(returned, 'DOING_REVIEW')
    await expect(panel(other)).toContainText('Раунд 2')
    await expect(panel(page)).toContainText('Раунд 2')
    const partial = await vote(other, 'Согласовать', 'Дата проверена')
    expect(partial.approval.state).toBe('OPEN')
    expect(partial.approval.id).not.toBe(rejected.approval.id)
    expect((await call<IssueDetail>(path)).status.code).toBe('REVIEW')
    await expect(panel(page)).toContainText('1 из 2')
    const complete = await vote(page, 'Согласовать', 'Макет принят')
    expect(complete.approval.state).toBe('APPROVED')
    expect((await call<IssueDetail>(path)).status.code).toBe('DONE')
    const history = await call<ResultPage<Approval>>(path + '/approvals')
    expect(
      history.data.map((a) => [a.round, a.issue_id, a.state, a.voters.filter((v) => v.decision).length]),
    ).toEqual([
      [2, issue.id, 'APPROVED', 2],
      [1, issue.id, 'REJECTED', 1],
    ])
    await checkViews()
    await expect(button(files, 'Скачать · Баннер.png')).toBeVisible()
  } finally {
    await other.context().close()
  }
})
