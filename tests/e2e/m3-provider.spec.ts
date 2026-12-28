import { createHmac, randomUUID } from 'node:crypto'
import { test, expect, request, type Locator, type Page } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { Release } from '../../packages/contracts/src/releases.js'
import type { Connection } from '../../packages/contracts/src/integrations.js'
import type { DevInput } from '../../packages/contracts/src/development.js'
import { signIn, origin } from './m1-api.js'

const btn = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
async function fit(page: Page, name: string) {
  const overflow = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll('dialog[open],.page,main,.dialog-content,.provider-section'),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
  )
  expect(overflow).toEqual([])
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

async function setup(page: Page, prefix: string) {
  const session = await signIn(page, 'owner@north.test')
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Оплата и возвраты ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const base = '/projects/' + project.id
  const create = (summary: string) =>
    session.call<IssueDetail>(base + '/issues', 'POST', {
      type_id: project.types.find((row) => !row.level)!.id,
      summary,
    })
  const connect = (provider: Connection['provider'], extra: Record<string, unknown> = {}) =>
    session.call<Connection & { signing_secret: string }>('/connections', 'POST', {
      provider,
      name: provider + ' ' + key,
      external_account: 'T123',
      project_ids: [project.id],
      scopes: ['read', 'write'],
      ...extra,
    })
  async function add(
    repo: string,
    kind: DevInput['kind'],
    external_id: string,
    payload: Partial<DevInput['payload']> = {},
    hours = 0,
  ) {
    const at = new Date(Date.parse('2027-02-02T10:00:00Z') + hours * 3600000).toISOString()
    const input: DevInput = {
      kind,
      external_id,
      delivery_id: randomUUID(),
      revision: 1,
      occurred_at: at,
      payload: {
        url: 'https://github.com/acme/shop/' + external_id,
        state: 'SUCCESS',
        ...(kind === 'DEPLOYMENT'
          ? { service: 'checkout', environment: 'production', completed_at: at }
          : {}),
        ...payload,
      },
    }
    return session.call('/dev/connections/' + repo + '/events', 'POST', input)
  }
  return {
    ...session,
    project,
    base,
    create,
    connect,
    add,
    path: '/t/north/p/' + key,
    dialog: page.getByRole('dialog'),
  }
}

test('T13 UI P4-04 P4-05 P4-06 AC-P4-03 AC-P4-04: карточка разработки, предупреждения и частота поставки', async ({
  page,
}) => {
  const { call, create, connect, base, path, add, dialog } = await setup(page, 'PIPE')
  const github = await connect('GITHUB', { external_account: 'acme/shop' })
  await connect('GITLAB', { external_account: 'acme/mobile' })
  const issue = await create('Возврат средств в личном кабинете')
  const release = await call<Release>(base + '/releases', 'POST', { name: '2.2' })
  await call(
    '/issues/' + issue.id + '/releases',
    'PUT',
    { fix_ids: [release.id], affects_ids: [] },
    issue.version,
  )
  await add(github.id, 'BRANCH', 'fix', { branch: 'feature/' + issue.key, state: 'ACTIVE' })
  await add(github.id, 'PULL_REQUEST', 'pull-82', {
    title: issue.key + ' Изменить правила возвратов',
    state: 'OPEN',
    approved: false,
    review_required: true,
  })
  await add(github.id, 'COMMIT', 'abcd', { message: issue.key + ' исправлена комиссия' })
  await add(github.id, 'BUILD', 'build-14', { commit_ids: ['abcd'], state: 'FAILED' })
  await add(github.id, 'FEATURE_FLAG', 'payments', {
    state: 'ENABLED',
    name: 'payments',
    issue_keys: [issue.key],
  })
  for (let n = 0; n < 4; n++)
    await add(github.id, 'DEPLOYMENT', 'deploy-' + n, { commit_ids: ['abcd'] }, 4 + n)
  await add(github.id, 'DEPLOYMENT', 'failed-deploy', { state: 'FAILED', commit_ids: ['abcd'] }, 2)
  await add(github.id, 'DEPLOYMENT', 'staging-deploy', { environment: 'staging', commit_ids: ['abcd'] }, 1)
  await page.goto('/t/north/i/' + issue.key)
  const panel = page.locator('.provider-section').filter({ hasText: 'Разработка' })
  await expect(panel.getByRole('link', { name: /Изменить правила возвратов/ })).toHaveCount(1)
  for (const name of ['Ветки', 'Коммиты', 'Проверка кода', 'История поставок', 'Флаги функций', 'Сборки'])
    await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(panel).toContainText('Требует проверки')
  await expect(panel).toContainText('production')
  await panel.getByRole('heading', { name: 'Разработка' }).scrollIntoViewIfNeeded()
  await fit(page, 'development')
  await page.goto(path + '/releases')
  await btn(page, 'Открыть 2.2').click()
  const sheet = page.locator('.release-sheet')
  for (const text of [
    'Открытый запрос на слияние',
    'Последняя сборка завершилась ошибкой',
    'Проверка кода не подтверждена',
    'Данные неполны',
    'Последняя синхронизация',
  ])
    await expect(sheet).toContainText(text)
  await fit(page, 'release-review')
  await btn(page, 'Метрики поставки').click()
  await dialog.getByLabel('Сервис').fill('checkout')
  await dialog.getByLabel('С даты включительно').fill('2027-02-01')
  await dialog.getByLabel('До даты, не включая её').fill('2027-02-01')
  await expect(btn(dialog, 'Рассчитать')).toBeDisabled()
  await dialog.getByLabel('До даты, не включая её').fill('2027-02-15')
  await btn(dialog, 'Рассчитать').click()
  await expect(dialog.locator('dd')).toHaveText(['4', '2', '4 ч'])
  await expect(dialog).toContainText('Пропущенные интервалы · 0')
  await fit(page, 'delivery-metrics')
})

test('T13 UI P4-05 X2-04: шаблон, безопасные HTML и Markdown, отдельное подтверждение Confluence', async ({
  page,
}) => {
  const { call, create, connect, base, path, dialog } = await setup(page, 'NOTE')
  const service = await connect('CONFLUENCE', { access_token: 'local-fixture-token' })
  const issue = await create('Заказ <img src=bad> и & возвраты')
  const release = await call<Release>(base + '/releases', 'POST', { name: 'Приёмка 2.3' })
  await call(
    '/issues/' + issue.id + '/releases',
    'PUT',
    { fix_ids: [release.id], affects_ids: [] },
    issue.version,
  )
  await page.goto(path + '/releases?release_id=' + release.id)
  await btn(page, 'Заметки к выпуску').click()
  await dialog.getByRole('checkbox', { name: 'Статус' }).check()
  await dialog.getByLabel('Название шаблона').fill('Для команды')
  await btn(dialog, 'Сохранить шаблон').click()
  await expect(
    dialog.getByRole('combobox', { name: 'Шаблон', exact: true }).locator('option:checked'),
  ).toHaveText('Для команды')
  await btn(dialog, 'Предпросмотр').click()
  await expect(dialog.locator('.notes-body')).toContainText(issue.key)
  const download = page.waitForEvent('download')
  await btn(dialog, 'Скачать Markdown').click()
  expect((await download).suggestedFilename()).toMatch(/\.md$/)
  await btn(dialog, 'Изменить параметры').click()
  await dialog.getByLabel('Формат файла').selectOption('HTML')
  await dialog.getByLabel('Куда отправить заметки').selectOption(service.id)
  await dialog.getByLabel('ID пространства Confluence').fill('1234')
  await btn(dialog, 'Предпросмотр').click()
  await expect(dialog.locator('.notes-body')).toContainText('Заказ <img src=bad> и & возвраты')
  await expect(dialog.locator('.notes-body img')).toHaveCount(0)
  await btn(dialog, 'Исходный текст').click()
  await expect(dialog.locator('pre')).toContainText('&lt;img src=bad&gt;')
  const html = page.waitForEvent('download')
  await btn(dialog, 'Скачать HTML').click()
  expect((await html).suggestedFilename()).toMatch(/\.html$/)
  await btn(dialog, 'Предпросмотр').click()
  const send = btn(dialog, 'Создать черновик в Confluence')
  await expect(send).toBeDisabled()
  await dialog.getByRole('checkbox', { name: 'Подтверждаю текст и выбранное пространство' }).check()
  await fit(page, 'release-notes')
  await send.click()
  await expect(dialog).toContainText('Черновик ожидает отправки')
  await expect(send).toHaveCount(0)
})

test('T13 UI X2-04: сопоставление Slack, подтверждение автора, команда перехода, страница и уведомление', async ({
  page,
}) => {
  const { call, project, me, path, dialog, connect } = await setup(page, 'CHAT')
  const slack = await connect('SLACK', {
    scopes: ['read', 'write', 'send'],
    access_token: 'local-fixture-token',
  })
  await connect('CONFLUENCE', { scopes: ['read'] })
  await page.goto('/t/north/admin/integrations')
  await page.getByText('Возможности адаптеров', { exact: true }).click()
  await expect(page.getByRole('region', { name: 'Возможности адаптеров' })).toContainText('SMTP')
  const row = page.locator('.integration-item').filter({ hasText: slack.name })
  await btn(row, 'Пользователи чата').click()
  const author = 'U77'
  await dialog.getByLabel('ID пользователя в чате').fill(author)
  await dialog.getByLabel('Участник организации').selectOption(me.user.id)
  await fit(page, 'chat-mapping')
  await btn(dialog, 'Связать пользователя').click()
  await expect(dialog).toHaveCount(0)
  const source = await request.newContext({ baseURL: origin })
  try {
    const data = JSON.stringify({
      type: 'event_callback',
      event_id: randomUUID(),
      team_id: 'T123',
      event: {
        type: 'app_mention',
        channel: 'C121',
        user: author,
        ts: '1741231232.73321',
        text: '<@B11> Разобрать сообщение о списании',
      },
    })
    const stamp = String(Math.floor(Date.now() / 1000)),
      signature = createHmac('sha256', slack.signing_secret)
        .update('v0:' + stamp + ':' + data)
        .digest('hex')
    const deliver = () =>
      source.post('/api/v1/hooks/' + slack.id, {
        data,
        headers: {
          'content-type': 'application/json',
          'x-slack-request-timestamp': stamp,
          'x-slack-signature': 'v0=' + signature,
        },
      })
    const first = await deliver()
    expect(first.status()).toBe(202)
    expect(await (await deliver()).json()).toEqual(await first.json())
  } finally {
    await source.dispose()
  }
  await page.goto(path + '/summary')
  await btn(page, 'Задачи из чата · 1').click()
  await expect(dialog.getByLabel('Заголовок')).toHaveValue('Разобрать сообщение о списании')
  await expect(btn(dialog, 'Создать задачу')).toBeDisabled()
  await dialog.getByLabel('Заголовок').fill('Вернуть комиссию за заказ')
  await dialog.getByRole('checkbox', { name: 'Подтверждаю проект и содержание задачи' }).check()
  await fit(page, 'chat-confirmation')
  await btn(dialog, 'Создать задачу').click()
  await expect(page.getByRole('heading', { name: 'Вернуть комиссию за заказ' })).toBeVisible()
  const message = page.locator('.provider-section').getByRole('link', { name: 'Slack' })
  await expect(message).toHaveAttribute('href', /^https:\/\/app\.slack\.com\//)
  await btn(page, 'Связать со страницей').click()
  const link = 'https://demo.atlassian.net/wiki/spaces/OPS/pages/992'
  await dialog.getByLabel('Ссылка на страницу').fill(link)
  await expect(dialog.getByLabel('ID страницы')).toHaveValue('992')
  await dialog.getByLabel('Название страницы').fill('Правила возвратов')
  await btn(dialog, 'Привязать').click()
  await expect(page.getByRole('link', { name: 'Правила возвратов' })).toHaveAttribute('href', link)
  await btn(page, 'Команда перехода для чата').click()
  await dialog.getByRole('combobox').first().selectOption({ index: 1 })
  await expect(dialog.locator('textarea')).toHaveValue(/^transition /)
  await btn(dialog, 'Закрыть').click()
  await btn(page, 'Уведомить в чате').click()
  await dialog.getByLabel('ID канала').fill('C121')
  await expect(dialog).toContainText('Вернуть комиссию за заказ')
  await fit(page, 'chat-notify')
  await btn(dialog, 'Отправить в канал').click()
  await expect(dialog).toHaveCount(0)
  await btn(page, 'Убрать ссылку · Правила возвратов').click()
  await btn(dialog, 'Убрать ссылку').click()
  await expect(page.getByRole('link', { name: 'Правила возвратов' })).toHaveCount(0)
  const pending = await call<{ data: unknown[] }>('/chat/requests?project_id=' + project.id)
  expect(pending.data).toHaveLength(0)
  await page.goto('/t/north/admin/integrations')
  await btn(row, 'Пользователи чата').click()
  await btn(dialog, 'Отключить привязку · ' + author).click()
  await btn(dialog, 'Отключить привязку').click()
  await expect(dialog).toHaveCount(0)
})
