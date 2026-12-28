import { test, expect, type Locator, type Page } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { Connection, Extension, Token, Webhook } from '../../packages/contracts/src/integrations.js'
import { signIn } from './m1-api.js'
const action = (view: Page | Locator, name: string) => view.getByRole('button', { name, exact: true })
async function fit(page: Page, name: string) {
  const hidden = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll('dialog[open],.page,main,.dialog-content,.integration-item'),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.className),
  )
  expect(hidden).toEqual([])
  await page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' })
}

test('X2-05 AC-X2-02: подключение команды и вебхука, отдельный токен и одновременный отзыв прав', async ({
  page,
}) => {
  const { call } = await signIn(page, 'owner@north.test')
  const key = 'DIG' + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Выпуск продукта ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const create = (summary: string) =>
    call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      summary,
      type_id: project.types.find((row) => !row.level)!.id,
    })
  const target = await create('Опубликовать приложение')
  const source = await create('Проверить сборку')
  await call(
    '/issues/' + source.id + '/links',
    'POST',
    { kind: 'BLOCKS', target_id: target.id },
    source.version,
  )
  const connection = await call<Connection>('/connections', 'POST', {
    name: 'События блокировок ' + key,
    provider: 'WEBHOOK',
    external_account: 'demo',
    scopes: ['read', 'send'],
    project_ids: [project.id],
    endpoint: 'https://hooks.example.org/blockers',
  })
  const admin = '/t/north/admin/integrations?tab=extensions'
  await page.goto(admin)
  const card = page.getByRole('article').filter({ hasText: 'Отчёт о блокировках' })
  const dialog = page.getByRole('dialog')
  await action(card, 'Подключить отчёт').click()
  await expect(dialog).toContainText('webhooks.receive')
  await expect(action(dialog, 'Подключить отчёт')).toBeDisabled()
  await dialog.getByLabel('Получатель событий').selectOption(connection.id)
  await dialog.getByRole('checkbox', { name: /Разрешаю чтение задач/ }).check()
  await fit(page, 'command-permissions')
  await action(dialog, 'Подключить отчёт').click()
  await expect(dialog).toHaveCount(0)
  const installed = (await call<{ data: Extension[] }>('/extensions')).data.find(
    (x) => x.active && x.manifest.id === 'demo.blocker-report',
  )!
  expect(installed.connection_id).toBe(connection.id)
  await action(card, 'Создать токен расширения').click()
  await expect(dialog).toContainText('только список блокирующих задач')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await action(dialog, 'Создать токен расширения').click()
  await expect(dialog.getByRole('heading', { name: 'Сохраните секрет' })).toBeVisible()
  await dialog.getByRole('checkbox', { name: 'Я сохранил значение' }).check()
  await action(dialog, 'Закрыть').last().click()
  const issue = '/t/north/i/' + target.key
  await page.goto(issue)
  const command = action(page, 'Показать блокирующие задачи · 1')
  await command.click()
  await expect(
    page.locator('.integration-detail').getByRole('link', { name: source.key + ' · ' + source.summary }),
  ).toBeVisible()
  await fit(page, 'command-list')
  await page.goto(admin)
  await action(card, 'Отключить расширение').click()
  await action(dialog, 'Отключить расширение').click()
  await expect(action(card, 'Подключить отчёт')).toBeVisible()
  const token = (await call<{ data: Token[] }>('/tokens')).data.find(
    (row) => row.extension_id === installed.id,
  )!
  expect(token.revoked_at).toBeTruthy()
  const hook = (await call<{ data: Webhook[] }>('/webhooks')).data.find(
    (row) => row.extension_id === installed.id,
  )!
  expect(hook.active).toBe(false)
  await page.goto(issue)
  await expect(page.getByRole('heading', { name: target.summary })).toBeVisible()
  await expect(command).toHaveCount(0)
})
