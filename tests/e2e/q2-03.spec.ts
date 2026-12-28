import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail, Transition } from '../../packages/contracts/src/types.js'
import type { DevInput, DevObject } from '../../packages/contracts/src/development.js'
import type { Release, ReleaseReadiness } from '../../packages/contracts/src/releases.js'
import type { SprintDetail } from '../../packages/contracts/src/sprints.js'
import { signIn } from './m1-api.js'
import { capture, transition } from './task-actions.js'

const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
const base = '/projects/10000000-0000-4000-8000-000000000001'
const shop = '/t/north/p/SHOP'

test('AC-Q2-03 P4-04 P4-05: SHOP-42 от трёх баллов и открытого PR до снимка 2.2 и заметок без фиктивного развёртывания', async ({
  page,
}) => {
  test.setTimeout(120000)
  const { call } = await signIn(page)
  const project = await call<ProjectDetail>(base)
  const repository = await call<{ id: string }>('/connections', 'POST', {
    provider: 'GITHUB',
    name: 'Оплата',
    external_account: 'acme/shop',
    scopes: ['read', 'write'],
    project_ids: [project.id],
  })
  const issue = await call<IssueDetail>(base + '/issues', 'POST', {
    summary: 'Исправить повторное списание',
    points: 3,
    type_id: project.types.find((t) => t.code === 'BUG')!.id,
  })
  expect(issue).toMatchObject({ key: 'SHOP-42', points: 3 })
  const url = '/issues/' + issue.id
  const version = (name: string) => call<Release>(base + '/releases', 'POST', { name })
  const affected = await version('2.1'),
    fix = await version('2.2')
  const assigned = await call<IssueDetail>(
    url + '/releases',
    'PUT',
    { affects_ids: [affected.id], fix_ids: [fix.id] },
    issue.version,
  )
  expect(assigned.releases.affects.map((r) => r.name)).toEqual(['2.1'])
  expect(assigned.releases.fix.map((r) => r.name)).toEqual(['2.2'])
  const board = await call<{ id: string }>('/boards', 'POST', {
    name: 'Платежи',
    kind: 'SCRUM',
    project_id: project.id,
    columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((name) => ({
      name,
      status_ids: project.statuses.filter((s) => s.category === name).map((s) => s.id),
    })),
  })
  const dates = { starts_at: '2027-02-01T09:00:00Z', ends_at: '2027-02-15T09:00:00Z' }
  const sprint = await call<SprintDetail>('/sprints', 'POST', {
    ...dates,
    board_id: board.id,
    name: 'Проверка оплаты',
    goal: 'Исправить списание',
  })
  const sprintPath = '/sprints/' + sprint.id
  await call(sprintPath + '/members', 'PUT', { add_ids: [issue.id], remove_ids: [] }, sprint.version)
  await call(sprintPath + '/start', 'POST', dates, 2)
  const pr: DevInput = {
    kind: 'PULL_REQUEST',
    external_id: 'pull-15',
    delivery_id: randomUUID(),
    revision: 8,
    occurred_at: '2027-02-02T11:00:00Z',
    payload: {
      state: 'OPEN',
      url: 'https://github.com/acme/shop/pull/15',
      title: issue.key + ' Проверка оплаты',
    },
  }
  const send = (event: DevInput) => call('/dev/connections/' + repository.id + '/events', 'POST', event)
  await send(pr)
  await send(pr)
  await page.goto('/t/north/i/' + issue.key)
  await expect(
    page.locator('.provider-section').getByRole('link', { name: /SHOP-42 Проверка оплаты/ }),
  ).toHaveCount(1)
  for (const status of ['DOING', 'REVIEW', 'DONE']) {
    const next = await call<{ data: Transition[] }>(url + '/transitions')
    const result = await transition(page, next.data, status, issue.key)
    expect(result.status.code).toBe(status)
    await expect(page.locator('.issue-actions .status-badge')).toHaveText(result.status.name)
  }
  const view = shop + '/releases?release_id=' + fix.id
  const ready = () => call<ReleaseReadiness>('/releases/' + fix.id + '/readiness')
  await page.goto(view)
  const sheet = page.locator('.release-sheet')
  await expect(sheet).toContainText('Открытый запрос на слияние')
  expect((await ready()).warnings.map((w) => w.kind)).toEqual(['OPEN_PR'])
  await capture(page, 'release-open-pr')
  await send({
    ...pr,
    delivery_id: randomUUID(),
    revision: 9,
    payload: { ...pr.payload, state: 'MERGED', approved: true },
  })
  expect((await ready()).warnings).toEqual([])
  const links = (await call<{ data: DevObject[] }>(url + '/development')).data
  expect(links).toHaveLength(1)
  expect(links[0]).toMatchObject({ kind: 'PULL_REQUEST', state: 'MERGED' })
  await page.goto(shop + '/board?board_id=' + board.id + '&sprint_id=' + sprint.id)
  const dialog = page.getByRole('dialog')
  await expect(page.locator('.sprint-summary')).toContainText('Активный')
  await button(page, 'Завершить спринт').press('Enter')
  const finish = button(dialog, 'Подтвердить завершение')
  await expect(finish).toBeEnabled()
  await finish.press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(await call<SprintDetail>(sprintPath)).toMatchObject({
    state: 'CLOSED',
    volume: { done_estimate: 3 },
  })
  await page.goto(view)
  await expect(sheet).toContainText('2.2')
  await expect(sheet).not.toContainText('Открытый запрос на слияние')
  await button(page, 'Выпустить').press('Enter')
  const publish = button(dialog, 'Подтвердить выпуск')
  await expect(publish).toBeEnabled()
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/releases/' + fix.id + '/publish'),
    ),
    publish.press('Enter'),
  ])
  expect(response.status()).toBe(200)
  expect((await response.json()).items).toHaveLength(1)
  await expect(dialog).toHaveCount(0)
  await expect(sheet).toContainText('Выпущена')
  await button(page, 'Снимок выпуска').press('Enter')
  await expect(sheet.locator('.release-items a')).toHaveCount(1)
  await expect(sheet.locator('.release-items')).toContainText('SHOP-42')
  await button(page, 'Заметки к выпуску').press('Enter')
  await button(dialog, 'Предпросмотр').press('Enter')
  await expect(dialog.locator('.notes-body')).toContainText('SHOP-42')
  await capture(page, 'release-shop-notes')
  const after = (await call<{ data: DevObject[] }>(url + '/development')).data
  expect(after.filter((row) => row.kind === 'DEPLOYMENT')).toHaveLength(0)
})
