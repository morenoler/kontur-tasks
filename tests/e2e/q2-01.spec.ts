import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type {
  HistoryEntry,
  IssueDetail,
  ProjectDetail,
  Transition,
} from '../../packages/contracts/src/types.js'
import type { Page as List } from '../../packages/contracts/src/client.js'
import { origin, signIn } from './m1-api.js'
import { capture, transition } from './task-actions.js'

const projectId = '10000000-0000-4000-8000-000000000001'
const bug = '30000000-0000-4000-8000-000000000001'
const ivanId = '20000000-0000-4000-8000-000000000002'
const title = 'Чек приходит дважды'

async function create(page: Page) {
  await page.goto('/t/north/p/SHOP/summary')
  await page.locator('.topbar-tools').getByRole('button', { name: 'Создать задачу' }).press('Enter')
  const form = page.getByRole('dialog', { name: 'Создать задачу' })
  await form.locator('select[name="type_id"]').selectOption(bug)
  await form.getByLabel('Название', { exact: true }).fill(title)
  await form.locator('select[name="assignee_id"]').selectOption(ivanId)
  await form.locator('input[name="due_date"]').fill('2027-01-15')
  const submit = form.getByRole('button', { name: 'Создать задачу' })
  await expect(submit).toBeEnabled()
  const [created] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + projectId + '/issues'),
    ),
    submit.press('Enter'),
  ])
  expect(created.status()).toBe(201)
  expect(await created.headerValue('etag')).toBe('"1"')
  const issue = (await created.json()) as IssueDetail
  expect(issue).toMatchObject({
    key: 'SHOP-42',
    version: 1,
    summary: title,
    assignee_id: ivanId,
    status: { code: 'TODO', category: 'TODO' },
    resolution_id: null,
    due_date: '2027-01-15',
  })
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  return issue
}

test('AC-Q2-01 Q2-02 Q2-03 Q2-04: SHOP-42 от входа до версии 5, отказ читателю и одноимённая задача в South', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const anna = await signIn(page)
  const issue = await create(page)
  const path = '/issues/' + issue.id
  const project = await anna.call<ProjectDetail>('/projects/' + projectId)
  const open = () => browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  const reader = await open()
  try {
    const elena = await signIn(reader, 'elena@north.test')
    await reader.goto('/t/north/i/SHOP-42')
    await expect(reader.getByRole('heading', { name: title })).toBeVisible()
    await expect(reader.getByRole('button', { name: 'Изменить задачу' })).toHaveCount(0)
    const denied = await reader.request.patch(elena.root + path, {
      headers: {
        Origin: origin,
        'X-CSRF-Token': elena.me.csrf_token,
        'If-Match': '"1"',
        'Idempotency-Key': randomUUID(),
      },
      data: { assignee_id: anna.me.user.id },
    })
    expect(denied.status()).toBe(403)
    expect(await elena.call(path)).toMatchObject({ version: 1, assignee_id: ivanId })
  } finally {
    await reader.close()
  }
  const south = await open()
  try {
    const pavel = await signIn(south, 'pavel@south.test', 'south')
    const missing = await south.request.get(pavel.root + path)
    expect(missing.status()).toBe(404)
    expect(await missing.text()).not.toContain(title)
    const other = await pavel.call<IssueDetail>('/issues/by-key/SHOP-42')
    expect(other.key).toBe(issue.key)
    expect(other.id).not.toBe(issue.id)
    await south.goto('/t/south/i/SHOP-42')
    await expect(south.getByRole('heading', { name: other.summary })).toBeVisible()
    await expect(south.getByText(title)).toHaveCount(0)
  } finally {
    await south.close()
  }
  const developer = await open()
  try {
    const ivan = await signIn(developer, 'ivan@north.test')
    await developer.goto('/t/north/i/SHOP-42')
    const keys = new Set<string>()
    const query = {
      jql: 'project = SHOP AND statusCategory != Done ORDER BY due ASC',
      fields: ['key', 'summary', 'due', 'assignee'],
      limit: 50,
    }
    const search = () => ivan.call<{ data: unknown[] }>('/search', 'POST', query)
    const route = path + '/transitions'
    let version = 1
    for (const code of ['DOING', 'REVIEW', 'DONE', 'TODO']) {
      const choices = await ivan.call<List<Transition>>(route)
      const [request, next] = await Promise.all([
        developer.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(route)),
        transition(developer, choices.data, code, issue.key),
      ])
      const key = await request.headerValue('idempotency-key')
      expect(key).toBeTruthy()
      expect(keys.has(key!)).toBe(false)
      keys.add(key!)
      expect(await request.headerValue('if-match')).toBe('"' + version + '"')
      version++
      expect(next).toMatchObject({ id: issue.id, version, status: { code } })
      await expect(developer.locator('.issue-actions .status-badge')).toHaveText(next.status.name)
      if (code === 'DONE') {
        expect(next.resolution?.code).toBe('FIXED')
        expect(next.resolved_at).toBeTruthy()
        const repeat = (id: string) =>
          developer.request.post(ivan.root + route, {
            headers: {
              Origin: origin,
              'X-CSRF-Token': ivan.me.csrf_token,
              'If-Match': '"3"',
              'Idempotency-Key': id,
            },
            data: request.postDataJSON(),
          })
        const replay = await repeat(key!)
        expect(replay.status()).toBe(200)
        expect(await replay.json()).toEqual(next)
        expect((await repeat(randomUUID())).status()).toBe(412)
        const history = await ivan.call<List<HistoryEntry>>(path + '/history')
        expect(history.data.filter((e) => e.action === 'issue.transitioned')).toHaveLength(3)
        expect((await search()).data).toEqual([])
      } else {
        expect(next.resolved_at).toBeNull()
        expect(next.resolution_id).toBeNull()
      }
      const board = await ivan.call<{ columns: { data: IssueDetail[] }[] }>('/boards/' + project.board_id)
      const cards = board.columns.flatMap((c) => c.data)
      expect(cards).toHaveLength(1)
      expect(cards[0]).toMatchObject({ id: issue.id, version, status: { code } })
    }
    expect((await search()).data).toEqual([
      {
        id: issue.id,
        key: 'SHOP-42',
        version: 5,
        summary: title,
        due: '2027-01-15',
        assignee: { id: ivanId, name: 'Иван' },
      },
    ])
    await capture(developer, 'shop-reopened')
  } finally {
    await developer.close()
  }
})
