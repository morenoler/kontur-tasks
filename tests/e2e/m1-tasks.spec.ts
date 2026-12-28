import { expect, test, type Page } from '@playwright/test'
import type {
  IssueComment,
  IssueDetail,
  Member,
  ProjectDetail,
  Transition,
} from '../../packages/contracts/src/types.js'
import type { Page as ResultPage } from '../../packages/contracts/src/client.js'

import { origin, signIn } from './m1-api.js'

async function capture(page: Page, name: string) {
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

async function setup(page: Page, prefix: string) {
  const identity = await signIn(page)
  const { call, me } = identity
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await call<ProjectDetail>('/projects', 'POST', {
    name: 'Витрина магазина ' + key,
    key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const team = await call<ResultPage<Member>>('/members')
  const ivan = team.data.find((item) => item.email === 'ivan@north.test')!
  const viewer = team.data.find((item) => item.email === 'elena@north.test')!
  const members = [
    { user_id: me.user.id, role: 'project_admin' },
    { user_id: ivan.user_id, role: 'member' },
    { user_id: viewer.user_id, role: 'viewer' },
  ]
  await call('/projects/' + project.id + '/members', 'PUT', { members }, project.version)
  const bug = project.types.find((item) => item.code === 'BUG')!
  const create = (summary: string) =>
    call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      type_id: bug.id,
      summary,
      assignee_id: me.user.id,
      due_date: '2027-01-15',
    })
  return { ...identity, key, project, ivan, viewer, bug, create }
}

async function transition(page: Page, candidates: Transition[], code: string, issueKey: string) {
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

test('T04 W1-01 W1-02 W1-03 B2-05 AC-B2-01 Q2-02 создание, безопасная разметка и постоянная ссылка', async ({
  page,
}) => {
  const { project, key, bug, ivan, call } = await setup(page, 'CARD')
  await page.goto('/t/north/p/' + key + '/summary')
  await expect(page.getByRole('heading', { name: project.name, exact: true })).toBeVisible()
  await page.locator('.topbar-tools').getByRole('button', { name: 'Создать задачу' }).press('Enter')
  const form = page.getByRole('dialog', { name: 'Создать задачу' })
  await form.locator('select[name="type_id"]').selectOption(bug.id)
  await form.getByLabel('Название', { exact: true }).fill('Чек приходит дважды')
  await form
    .getByLabel('Описание', { exact: true })
    .fill('**Оплата**\n\n[тест](javascript:alert(1)) <script>document.body.remove()</script>')
  await form.locator('select[name="assignee_id"]').selectOption(ivan.user_id)
  await form.locator('input[name="due_date"]').fill('2027-01-15')
  const submit = form.getByRole('button', { name: 'Создать задачу' })
  await expect(submit).toBeEnabled()
  await capture(page, 'create-issue')
  const [response] = await Promise.all([
    page.waitForResponse(
      (result) => result.request().method() === 'POST' && result.url().endsWith('/issues'),
    ),
    submit.press('Enter'),
  ])
  expect(response.status()).toBe(201)
  const issue = (await response.json()) as IssueDetail
  expect(issue).toMatchObject({
    key: key + '-1',
    assignee_id: ivan.user_id,
    due_date: '2027-01-15',
    version: 1,
  })
  await expect(page).toHaveURL(origin + '/t/north/i/' + issue.key)
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  await expect(page.locator('.issue-main .markdown strong')).toHaveText('Оплата')
  await expect(page.locator('.issue-main .markdown a,.issue-main .markdown script')).toHaveCount(0)
  await expect(page.locator('.issue-facts')).toContainText('Иван')
  await capture(page, 'issue-drawer')
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(origin + '/t/north/p/' + key + '/summary')
  await page.goto('/t/north/i/' + issue.key)
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  await capture(page, 'issue-page')
  const actual = await call<IssueDetail>('/issues/' + issue.id)
  expect(actual.id).toBe(issue.id)
})

test('T04 B3-01 B3-02 AC-B3-01 переходы, обязательная резолюция и возврат в работу', async ({ page }) => {
  const { call, create } = await setup(page, 'FLOW')
  let issue = await create('Проверить страницу оплаты')
  await page.goto('/t/north/i/' + issue.key)
  for (const code of ['DOING', 'REVIEW', 'DONE', 'TODO']) {
    const transitions = await call<ResultPage<Transition>>('/issues/' + issue.id + '/transitions')
    issue = await transition(page, transitions.data, code, issue.key)
    expect(issue.status.code).toBe(code)
    await expect(page.locator('.issue-actions .status-badge')).toHaveText(issue.status.name)
    if (code === 'DONE') {
      expect(issue.resolution?.code).toBe('FIXED')
      expect(issue.resolved_at).toBeTruthy()
    } else {
      expect(issue.resolution_id).toBeNull()
      expect(issue.resolved_at).toBeNull()
    }
  }
  expect(issue.version).toBe(5)
})

test('T04 A3-04 W1-03 AC-A3-01 новая версия не стирает ввод и требует подтверждения', async ({ page }) => {
  const { call, create } = await setup(page, 'RACE')
  const issue = await create('Обложка заказа')
  await page.goto('/t/north/i/' + issue.key)
  await page.getByRole('button', { name: 'Изменить задачу' }).press('Enter')
  const form = page.getByRole('dialog', { name: 'Изменить задачу' })
  const field = form.getByLabel('Название', { exact: true })
  await field.fill('Новая обложка заказа')
  await expect(form.getByRole('button', { name: 'Сохранить', exact: true })).toBeEnabled()
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/configuration?**', async (route) => {
    await pending
    await route.continue()
  })
  const remote = await call<IssueDetail>(
    '/issues/' + issue.id,
    'PATCH',
    {
      description: 'Проверить масштаб на планшете.',
    },
    issue.version,
  )
  expect(remote.version).toBe(2)
  // Live events may already have exposed the newer version. Both paths still require confirmation.
  const submit = form.getByRole('button', { name: 'Сохранить', exact: true })
  if (await submit.count())
    await submit.press('Enter').catch(async (error: unknown) => {
      if (!(await form.getByRole('button', { name: 'Применить к новой версии' }).count())) throw error
    })
  await expect(form.locator('.conflict')).toContainText(remote.description)
  await expect(field).toHaveValue('Новая обложка заказа')
  // Enter in the input must not turn the stale draft into a confirmed overwrite.
  const apply = form.getByRole('button', { name: 'Применить к новой версии' })
  try {
    await field.press('Enter')
    await expect(apply).toBeFocused({ timeout: 2000 })
    await expect(apply).toBeDisabled()
  } finally {
    release()
  }
  await expect(apply).toBeEnabled()
  expect((await call<IssueDetail>('/issues/' + issue.id)).version).toBe(remote.version)
  await capture(page, 'conflict')
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'PATCH' && response.url().endsWith('/issues/' + issue.id),
    ),
    form.getByRole('button', { name: 'Применить к новой версии' }).press('Enter'),
  ])
  expect(response.status()).toBe(200)
  const updated = (await response.json()) as IssueDetail
  expect(updated).toMatchObject({
    version: 3,
    summary: 'Новая обложка заказа',
    description: remote.description,
  })
  await expect(page.getByRole('heading', { name: updated.summary })).toBeVisible()
})

test('T04 W1-04 AC-W1-02 B1-03 подзадача наследует проект, наблюдатель читает без правки', async ({
  page,
  browser,
}) => {
  const { create, viewer } = await setup(page, 'SUB')
  const issue = await create('Познакомить команду с проектом')
  await page.goto('/t/north/i/' + issue.key)
  await page.getByRole('button', { name: 'Добавить подзадачу' }).press('Enter')
  const form = page.getByRole('dialog', { name: 'Создать задачу' })
  await expect(form.getByRole('combobox', { name: 'Проект', exact: true })).toBeDisabled()
  await expect(form.locator('[name="parent_id"]')).toHaveValue(issue.key)
  await form.getByLabel('Название', { exact: true }).fill('Подготовить показ')
  const createChild = form.getByRole('button', { name: 'Создать задачу' })
  // A key press, unlike a click, does not wait for the type-specific form to finish loading.
  await expect(createChild).toBeEnabled()
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith('/issues'),
    ),
    createChild.press('Enter'),
  ])
  expect(response.status()).toBe(201)
  const child = (await response.json()) as IssueDetail
  expect(child).toMatchObject({
    parent_id: issue.id,
    project_id: issue.project_id,
    type: { code: 'SUBTASK' },
  })
  await expect(page.getByRole('heading', { name: child.summary })).toBeVisible()
  await page.locator('.issue-subhead').getByRole('link').filter({ hasText: issue.key }).press('Enter')
  await expect(page.locator('.related-link')).toContainText(child.key)
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await signIn(reader, viewer.email)
    await reader.goto('/t/north/i/' + child.key)
    await expect(reader.getByRole('heading', { name: child.summary })).toBeVisible()
    await expect(reader.getByRole('button', { name: 'Изменить задачу' })).toHaveCount(0)
    await expect(reader.getByRole('button', { name: /^Изменить статус/ })).toHaveCount(0)
    await expect(reader.locator('.composer')).toHaveCount(0)
    await capture(reader, 'read-only')
  } finally {
    await reader.close()
  }
})

async function dragCard(page: Page, issueKey: string, category: string, allowed: boolean) {
  const handle = page.locator('[data-card-key="' + issueKey + '"] .issue-key')
  const target = page.locator('[data-column="' + category + '"]')
  await expect(handle).toBeVisible()
  const at = await handle.boundingBox()
  if (!at) throw new Error('Не найдена карточка ' + issueKey)
  await page.mouse.move(at.x + 5, at.y + at.height / 2)
  await page.mouse.down()
  try {
    await page.mouse.move(at.x + 23, at.y + at.height / 2, { steps: 4 })
    await expect(target).toHaveClass(allowed ? /target-available/ : /target-blocked/)
    const point = await target.boundingBox()
    if (!point) throw new Error('Не найдена колонка ' + category)
    await page.mouse.move(point.x + point.width / 2, point.y + 120, { steps: 14 })
    await expect(target).toHaveClass(/is-over/)
  } finally {
    await page.mouse.up()
  }
}

test('T07 P1-01 P1-02 B2-05 перенос карточки и смена статуса с клавиатуры не обходят процесс', async ({
  page,
}) => {
  const { call, create, key } = await setup(page, 'PLAN')
  let issue = await create('Сверить возвраты за месяц')
  const extra = await create('Уточнить требования к чеку')
  const boardPath = '/t/north/p/' + key + '/board'
  await page.goto(boardPath)
  const item = '[data-card-key="' + issue.key + '"]'
  const inColumn = (category: string) => page.locator('[data-column="' + category + '"] ' + item)
  await expect(page.locator('.board-column')).toHaveCount(3)
  await expect(inColumn('TODO')).toContainText(issue.summary)
  const search = page.getByRole('searchbox', { name: 'Поиск на доске' })
  await search.fill('возврат')
  await expect(page.locator('[data-card-key="' + extra.key + '"]')).toHaveCount(0)
  await expect(inColumn('TODO')).toContainText(issue.summary)
  await page.reload()
  await expect(search).toHaveValue('возврат')
  await page.getByRole('button', { name: 'Сбросить фильтры' }).press('Enter')
  await expect(page.locator('.board-card')).toHaveCount(2)
  await inColumn('TODO').getByRole('link').press('Enter')
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.board-column')).toHaveCount(3)

  const choices = async () =>
    (await call<ResultPage<Transition>>('/issues/' + issue.id + '/transitions')).data
  const desktop = test.info().project.name === 'desktop'
  const commands: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/transitions')) commands.push(request.url())
  })
  if (desktop) {
    await dragCard(page, issue.key, 'DONE', false)
    await expect(inColumn('TODO')).toHaveCount(1)
    expect(commands).toHaveLength(0)
    await dragCard(page, issue.key, 'IN_PROGRESS', true)
  } else {
    await transition(page, await choices(), 'DOING', issue.key)
  }
  await expect(inColumn('IN_PROGRESS')).toHaveCount(1)
  await expect(inColumn('TODO')).toHaveCount(0)
  await expect(page.locator(item)).toHaveCount(1)
  expect(commands).toHaveLength(1)
  issue = await transition(page, await choices(), 'REVIEW', issue.key)
  await expect(inColumn('IN_PROGRESS').locator('.status-badge')).toHaveText(issue.status.name)
  await capture(page, 'board')
  if (desktop) {
    await dragCard(page, issue.key, 'DONE', true)
    const form = page.getByRole('dialog', { name: 'Изменить статус', exact: true })
    await expect(form.locator('select[name="resolution_id"]')).toBeVisible()
    expect(commands).toHaveLength(2)
    expect((await call<IssueDetail>('/issues/' + issue.id)).status.code).toBe('REVIEW')
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    await expect(inColumn('IN_PROGRESS')).toHaveCount(1)
    await expect(inColumn('DONE')).toHaveCount(0)
    await dragCard(page, issue.key, 'DONE', true)
    const option = (await choices())
      .find((move) => move.to_status.code === 'DONE')!
      .fields.resolution_id!.options.find((entry) => entry.code === 'FIXED')!
    await form.locator('select[name="resolution_id"]').selectOption(option.id)
    const [result] = await Promise.all([
      page.waitForResponse(
        (response) => response.request().method() === 'POST' && response.url().endsWith('/transitions'),
      ),
      form.getByRole('button', { name: 'Изменить статус', exact: true }).click(),
    ])
    expect(result.status()).toBe(200)
    issue = (await result.json()) as IssueDetail
  } else {
    issue = await transition(page, await choices(), 'DONE', issue.key)
  }
  expect(issue.resolution?.code).toBe('FIXED')
  await expect(inColumn('DONE')).toContainText(issue.summary)
  await page.reload()
  await expect(inColumn('DONE')).toHaveCount(1)
  await expect(page.locator(item)).toHaveCount(1)
  expect(commands).toHaveLength(3)
  expect((await call<IssueDetail>('/issues/' + issue.id)).version).toBe(4)
})

test('T05 W2-01 W2-02 A3-06 X1-07 AC-W2-01 личный черновик, упоминание, ответы и события двух участников', async ({
  page,
  browser,
}) => {
  const { call, create, ivan } = await setup(page, 'FEED')
  const issue = await create('Подготовить отчёт по корзине')
  const address = '/t/north/i/' + issue.key
  const draft = 'Посмотри **отчёт**, пожалуйста.'
  await page.goto(address)
  const input = page.getByRole('textbox', { name: 'Комментарий', exact: true })
  await input.fill(draft)
  await page.getByRole('button', { name: 'Сохранить черновик' }).press('Enter')
  await expect(page.getByText('Черновик сохранён в этой вкладке')).toBeVisible()
  await page.reload()
  await expect(input).toHaveValue(draft)
  const colleague = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const ivanSession = await signIn(colleague, ivan.email)
    const stream = colleague.waitForResponse((response) => response.url().endsWith('/events'))
    await colleague.goto(address)
    await expect(colleague.getByRole('textbox', { name: 'Комментарий', exact: true })).toHaveValue('')
    await expect(colleague.locator('.thread')).toHaveCount(0)
    expect((await stream).status()).toBe(200)
    await input.press('Home')
    await page.getByRole('button', { name: 'Упомянуть участника' }).click()
    await page.locator('.mention-menu').getByRole('button', { name: 'Иван', exact: true }).click()
    await expect(input).toHaveValue('@[Иван](user:' + ivan.user_id + ') ' + draft)
    const [post] = await Promise.all([
      page.waitForResponse(
        (result) => result.request().method() === 'POST' && result.url().endsWith('/comments'),
      ),
      page.getByRole('button', { name: 'Отправить' }).press('Enter'),
    ])
    expect(post.status()).toBe(201)
    const comment = (await post.json()) as IssueComment
    expect(comment).toMatchObject({ issue_id: issue.id, version: 1, parent_id: null, visibility: 'SHARED' })
    await expect(input).toHaveValue('')
    await expect(page.getByText('Черновик сохранён в этой вкладке')).toHaveCount(0)
    // The second session stays on the issue throughout. It must see the change without a reload.
    await expect(colleague.locator('.thread .mention')).toHaveText('Иван')
    await expect(colleague.locator('.thread .markdown strong')).toHaveText('отчёт')
    await colleague.getByRole('button', { name: 'Уведомления', exact: true }).click()
    const notification = colleague.locator('.notification-entry').filter({ hasText: issue.key })
    await expect(notification).toHaveClass(/unread/)
    await expect(notification).toContainText('упомянул')
    await capture(colleague, 'notifications')
    const [read] = await Promise.all([
      colleague.waitForResponse(
        (response) => response.request().method() === 'PATCH' && response.url().includes('/notifications/'),
      ),
      notification.getByRole('button', { name: 'Отметить прочитанным' }).click(),
    ])
    expect(read.status()).toBe(200)
    await expect(notification).not.toHaveClass(/unread/)
    await colleague.keyboard.press('Escape')
    await colleague.locator('.thread').getByRole('button', { name: 'Ответить' }).press('Enter')
    const responseForm = colleague.locator('.thread .composer')
    await responseForm.getByRole('textbox').fill('Отчёт проверен, всё в порядке.')
    await responseForm.getByRole('button', { name: 'Ответить' }).press('Enter')
    await expect(page.locator('.thread-replies')).toContainText('Отчёт проверен')
    await capture(page, 'discussion')
    const thread = page.locator('.thread > .comment')
    await thread.getByRole('button', { name: 'Изменить комментарий' }).press('Enter')
    await thread.getByRole('textbox').fill('Готово к публикации.')
    await thread.getByRole('button', { name: 'Сохранить', exact: true }).press('Enter')
    await expect(colleague.locator('.thread > .comment')).toContainText('Готово к публикации.')
    const list = await call<ResultPage<IssueComment>>('/issues/' + issue.id + '/comments')
    expect(list.data.find(({ id }) => id === comment.id)?.version).toBe(2)
    expect(list.data.find(({ author }) => author.id === ivan.user_id)?.parent_id).toBe(comment.id)
    await thread.getByRole('button', { name: 'Удалить комментарий' }).press('Enter')
    await page.getByRole('dialog').getByRole('button', { name: 'Удалить комментарий' }).press('Enter')
    await expect(thread).toContainText('Комментарий удалён')
    await expect(page.locator('.thread-replies')).toContainText('Отчёт проверен')
    const current = await ivanSession.call<IssueDetail>('/issues/' + issue.id)
    const updated = await ivanSession.call<IssueDetail>(
      '/issues/' + issue.id,
      'PATCH',
      {
        summary: 'Опубликовать отчёт по корзине',
      },
      current.version,
    )
    await expect(page.getByRole('heading', { name: updated.summary })).toBeVisible()
    await page.getByRole('button', { name: 'История' }).press('Enter')
    await expect(page.locator('.history-feed')).toContainText('Анна')
    await expect(page.locator('.history-feed')).toContainText('Иван')
    const edit = page.locator('.history-row').filter({ hasText: updated.summary })
    await expect(edit).toContainText('Иван')
    await expect(edit).toContainText(issue.summary)
    await capture(page, 'history')
    await page.reload()
    await expect(input).toHaveValue('')
  } finally {
    await colleague.close()
  }
})

test('T06 W3-01 AC-W3-01 A3-06 назначение из строки обновляет одну карточку на открытой доске', async ({
  page,
}) => {
  const { call, create, key, ivan } = await setup(page, 'ASSIGN')
  const issue = await create('Разобрать возврат')
  const board = await page.context().newPage()
  try {
    const path = '/t/north/p/' + key
    await board.goto(path + '/board')
    const card = board.locator('[data-card-key="' + issue.key + '"]')
    await expect(card.locator('.card-person')).toHaveAttribute('title', 'Анна')
    await page.goto(path + '/list')
    const row = page.getByRole('row').filter({ hasText: issue.key })
    const edit = row.getByRole('button', { name: 'Изменить · Исполнитель · ' + issue.key })
    const field = row.getByRole('combobox', { name: 'Исполнитель' })
    const writes: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'PATCH' && request.url().endsWith('/issues/' + issue.id))
        writes.push(request.url())
    })
    await edit.press('Enter')
    await field.selectOption(ivan.user_id)
    await field.press('Escape')
    await expect(edit).toBeFocused()
    await expect(row.locator('.col-assignee')).toContainText('Анна')
    expect(writes).toHaveLength(0)
    await edit.press('Enter')
    await field.selectOption(ivan.user_id)
    await field.press('Enter')
    await expect(row.locator('.col-assignee .person')).toContainText('Иван')
    await expect(card.locator('.card-person')).toHaveAttribute('title', 'Иван')
    await expect(card).toHaveCount(1)
    expect(writes).toHaveLength(1)
    expect(await call('/issues/' + issue.id)).toMatchObject({ assignee_id: ivan.user_id, version: 2 })
  } finally {
    await board.close()
  }
})

test('W3-01 B2-05 A3-04 конфликт в ячейке требует явного подтверждения правки', async ({ page }) => {
  const { call, create, key } = await setup(page, 'MERGE')
  const issue = await create('Исходное название')
  await page.goto('/t/north/p/' + key + '/list')
  const row = page.getByRole('row').filter({ hasText: issue.key })
  await row.getByRole('button', { name: 'Изменить · Название · ' + issue.key }).press('Enter')
  const field = row.getByRole('textbox', { name: 'Название' })
  const confirm = row.getByRole('button', { name: 'Применить к новой версии' })
  await field.fill('Локальная правка')
  const path = '/issues/' + issue.id
  const remote = await call<IssueDetail>(path, 'PATCH', { summary: 'Согласовано коллегой' }, issue.version)
  await expect(row.getByRole('alert')).toContainText(remote.summary)
  await expect(confirm).toBeEnabled()
  await field.press('Enter')
  await expect(confirm).toBeFocused()
  await expect(field).toHaveValue('Локальная правка')
  expect((await call<IssueDetail>(path)).version).toBe(remote.version)
  await confirm.press('Enter')
  await expect(row.locator('.row-summary')).toHaveText('Локальная правка')
  expect((await call<IssueDetail>(path)).version).toBe(remote.version + 1)
})

test('T06 W3-01 W4-01 B2-03 B2-06 список, правка в ячейке, поиск по ключу и избранное', async ({ page }) => {
  const { call, create, key } = await setup(page, 'GRID')
  const issue = await create('Разобрать запросы по авторизации')
  const extra = await create('Сверить состав заказов')
  await page.goto('/t/north/p/' + key + '/list')
  const table = page.getByRole('table', { name: 'Список задач' })
  const title = table.getByRole('button', { name: 'Изменить · Название · ' + issue.key, exact: true })
  const editor = table.getByRole('textbox', { name: 'Название', exact: true })
  const row = table.getByRole('row').filter({ hasText: issue.key })
  await expect(table.locator('tbody tr')).toHaveCount(2)
  await capture(page, 'project-list')
  await page.getByRole('button', { name: 'Столбцы', exact: true }).click()
  const reporter = page.getByRole('checkbox', { name: 'Заявитель' })
  await reporter.click()
  await expect(reporter).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(table.locator('th.col-reporter')).toBeVisible()
  await table.getByRole('button', { name: 'Название', exact: true }).press('Enter')
  await expect(table.locator('th.col-summary')).toHaveAttribute('aria-sort', 'ascending')
  await expect(table.locator('tbody tr').first()).toContainText(issue.key)
  const filter = page.getByRole('searchbox', { name: 'Поиск по названию или ключу' })
  await filter.fill('авторизации')
  await filter.press('Enter')
  await expect(row).toContainText(issue.summary)
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await expect(table).not.toContainText(extra.key)
  const patches: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.url().endsWith('/issues/' + issue.id))
      patches.push(request.url())
  })
  await title.press('Enter')
  await editor.fill('Отмена этой правки')
  await editor.press('Escape')
  await expect(title).toBeFocused()
  await expect(row).toContainText(issue.summary)
  expect(patches).toHaveLength(0)
  const updated = 'Проверить поля авторизации ' + key
  await title.press('Enter')
  await editor.fill(updated)
  await editor.press('Enter')
  await expect(row).toContainText(updated)
  expect(patches).toHaveLength(1)
  expect((await call<IssueDetail>('/issues/' + issue.id)).summary).toBe(updated)
  await row.locator('.row-summary').press('Enter')
  await expect(page.getByRole('heading', { name: updated })).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Добавить в избранное' }).press('Enter')
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Убрать из избранного' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(filter).toHaveValue('авторизации')
  await expect(table.locator('th.col-reporter')).toBeVisible()
  await page.goto('/t/north/home')
  await expect(page.locator('.home-table')).toContainText(updated)
  await capture(page, 'my-work')
  await page.getByRole('button', { name: 'Избранное', exact: true }).press('Enter')
  const favorite = page.locator('.pinned-row').filter({ hasText: issue.key })
  await expect(favorite).toContainText(updated)
  await favorite.getByRole('button', { name: 'Убрать из избранного' }).press('Enter')
  await expect(favorite).toHaveCount(0)
  if (test.info().project.name === 'mobile') await page.getByRole('button', { name: 'Открыть поиск' }).click()
  const search = page.getByRole('searchbox', { name: 'Поиск задач и проектов' })
  await search.fill('авторизации ' + key)
  await expect(page.locator('.quick-results')).toContainText(updated)
  await capture(page, 'quick-results')
  await search.fill(issue.key.toLowerCase())
  await search.press('Enter')
  await expect(page).toHaveURL(origin + '/t/north/i/' + issue.key)
  await expect(page.getByRole('heading', { name: updated })).toBeVisible()
})

test('W2-01 B2-05 выбор упоминания не перехватывает следующий фокус отправки', async ({ page }) => {
  const { create, ivan } = await setup(page, 'FOCUS')
  const issue = await create('Быстрая отправка после упоминания')
  await page.goto('/t/north/i/' + issue.key)
  const input = page.getByRole('textbox', { name: 'Комментарий', exact: true })
  await input.fill('Проверить отчёт')
  await input.press('Home')
  await page.getByRole('button', { name: 'Упомянуть участника' }).click()
  const option = page.locator('.mention-menu').getByRole('button', { name: 'Иван', exact: true })
  const send = page.getByRole('button', { name: 'Отправить' })
  await expect(option).toBeVisible()
  // Reproduce a quick focus change between selecting an item and the next
  // paint, independently of timing on the CI worker or the browser engine.
  await option.evaluate(async (item) => {
    const submit = item.closest('form')!.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        submit.focus()
        requestAnimationFrame(() => resolve())
      })
      if (item instanceof HTMLElement) item.click()
    })
  })
  await expect(input).toHaveValue('@[Иван](user:' + ivan.user_id + ') Проверить отчёт')
  expect(await send.evaluate((button) => document.activeElement === button)).toBe(true)
  await page.keyboard.press('Enter')
  await expect(page.locator('.thread .mention')).toHaveText('Иван')
})

test('T05 W2-01 A3-04 после правки комментария удаление использует подтверждённую версию даже при задержке списка', async ({
  page,
}) => {
  const { call, create } = await setup(page, 'SLOW')
  const issue = await create('Доставка')
  const path = '/issues/' + issue.id + '/comments'
  const comment = await call<IssueComment>(path, 'POST', { body: 'Первая версия', visibility: 'SHARED' })
  await page.goto('/t/north/i/' + issue.key)
  const thread = page.locator('.thread > .comment')
  await thread.getByRole('button', { name: 'Изменить комментарий' }).click()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**' + path + '*', async (route) => {
    if (route.request().method() === 'GET') await gate
    await route.continue().catch(() => {})
  })
  try {
    await thread.getByRole('textbox').fill('Вторая версия')
    const [saved] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/comments/' + comment.id) && r.request().method() === 'PATCH',
      ),
      thread.getByRole('button', { name: 'Сохранить', exact: true }).press('Enter'),
    ])
    expect(saved.status()).toBe(200)
    await thread.getByRole('button', { name: 'Удалить комментарий' }).press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Удалить комментарий' })
    await expect(dialog.locator('.removal-preview')).toHaveText('Вторая версия', { timeout: 2000 })
    const [removed] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/comments/' + comment.id) && r.request().method() === 'DELETE',
      ),
      dialog.getByRole('button', { name: 'Удалить комментарий' }).press('Enter'),
    ])
    expect(removed.request().headers()['if-match']).toBe('"2"')
    expect(removed.status()).toBe(204)
  } finally {
    release()
  }
  await expect(thread).toContainText('Комментарий удалён')
})

test('T04 A3-04 фокус подтверждения при событии во время незавершённой записи', async ({ page }) => {
  const { create, call } = await setup(page, 'SSE')
  const issue = await create('Товар')
  await page.goto('/t/north/i/' + issue.key)
  await page.getByRole('button', { name: 'Изменить задачу' }).press('Enter')
  const form = page.getByRole('dialog', { name: 'Изменить задачу' })
  const input = form.getByLabel('Название', { exact: true })
  await input.fill('Мой вариант')
  const path = '/issues/' + issue.id
  let begin!: () => void, release!: () => void
  const inFlight = new Promise<void>((resolve) => {
    begin = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**' + path, async (route) => {
    if (route.request().method() === 'PATCH') {
      begin()
      await gate
    }
    await route.continue().catch(() => {})
  })
  const response = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(path))
  const save = form.getByRole('button', { name: 'Сохранить', exact: true })
  await expect(save).toBeEnabled()
  await save.press('Enter')
  await inFlight
  const apply = form.getByRole('button', { name: 'Применить к новой версии' })
  try {
    await call(path, 'PATCH', { summary: 'Другая версия' }, issue.version)
    await expect(form.locator('.conflict')).toContainText('Другая версия')
    await input.press('Enter')
    await expect(apply).toBeFocused({ timeout: 2000 })
    await expect(apply).toBeDisabled()
  } finally {
    release()
  }
  expect((await response).status()).toBe(412)
  await expect(input).toHaveValue('Мой вариант')
  await expect(apply).toBeEnabled()
  await expect(apply).toBeFocused()
  expect((await call<IssueDetail>(path)).summary).toBe('Другая версия')
})
