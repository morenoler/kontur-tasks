import { expect, test, type Page, type Locator } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import type { RuleDetail, Recurrence } from '../../packages/contracts/src/rules.js'
import { signIn } from './m1-api.js'
const btn = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
async function setup(page: Page, prefix: string) {
  const session = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Автоматизация ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const issue = await session.call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    type_id: project.types.find((t) => t.level === 0)!.id,
    summary: 'Сверка ' + key,
  })
  return {
    ...session,
    project,
    issue,
    pagePath: '/t/north/p/' + key + '/automation',
    cardPath: '/t/north/i/' + issue.key,
  }
}
async function capture(page: Page, name: string) {
  const fits = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open],main,.page')].every(
      (el) => el.scrollWidth - el.clientWidth < 2,
    ),
  )
  expect(fits, 'У страницы нет горизонтальной прокрутки').toBe(true)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

test('X1-01 X1-03 X1-04 X1-05: правило с условием, симуляция, публикация, ручной запуск и журнал', async ({
  page,
}) => {
  const { issue, project, pagePath, cardPath, call } = await setup(page, 'AUT')
  await page.goto('/t/north/p/' + project.key + '/summary')
  await page.getByRole('link', { name: 'Автоматизация', exact: true }).press('Enter')
  await expect(page).toHaveURL(new RegExp(pagePath + '$'))
  await btn(page, 'Новое правило').press('Enter')
  await page.getByRole('button', { name: /Без шаблона/ }).press('Enter')
  const editor = page.getByRole('dialog', { name: 'Новое правило' })
  const name = editor.getByLabel('Название правила', { exact: true })
  await expect(name).toBeFocused()
  await name.fill('Проверить свободные задачи')
  await btn(editor, 'Добавить первый шаг').press('Enter')
  const choice = page.getByRole('dialog', { name: 'Добавить шаг' })
  await btn(choice, 'Условие').press('Enter')
  await expect(editor.getByRole('textbox', { name: 'Запрос JQL', exact: true })).toHaveValue(
    'assignee IS EMPTY',
  )
  await btn(editor, 'Добавить шаг · Если да').press('Enter')
  await btn(choice, 'Добавить комментарий').press('Enter')
  await expect(choice).toHaveCount(0)
  const commentBody = editor.getByRole('textbox', { name: 'Текст', exact: true })
  await commentBody.fill('Проверено правило {{issue.key}}')
  await expect(commentBody).toHaveValue('Проверено правило {{issue.key}}')
  await capture(page, 'rule-builder')
  const saveDraft = btn(editor, 'Сохранить черновик')
  await expect(saveDraft).toBeEnabled()
  const posted = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/rules'), {
    timeout: 30000,
  })
  await saveDraft.click()
  const draftResponse = await posted
  expect(draftResponse.status()).toBe(201)
  expect(await draftResponse.json()).toMatchObject({ name: 'Проверить свободные задачи', state: 'DRAFT' })
  // Provisioning the service account advances the site's access revision.
  await expect(editor).toHaveCount(0, { timeout: 20000 })
  const record = page.getByRole('article').filter({ hasText: 'Проверить свободные задачи' })
  await expect(record).toContainText('Черновик')
  await btn(record, 'Проверить').press('Enter')
  const preview = page.getByRole('dialog', { name: /Проверить ·/ })
  await preview.getByRole('searchbox').fill(issue.key)
  await preview.getByRole('button', { name: new RegExp(issue.key) }).press('Enter')
  await btn(preview, 'Проверить').press('Enter')
  await expect(preview).toContainText('Добавить комментарий')
  expect((await call<{ data: unknown[] }>('/issues/' + issue.id + '/comments')).data).toHaveLength(0)
  await btn(preview, 'Отмена').press('Enter')
  await btn(record, 'Опубликовать').press('Enter')
  await btn(page.getByRole('dialog'), 'Опубликовать').press('Enter')
  await expect(record).toContainText('Включено')
  await page.goto(cardPath)
  await btn(page, 'Запустить правило').press('Enter')
  await btn(page, 'Проверить свободные задачи').press('Enter')
  const dialog = page.getByRole('dialog')
  await btn(dialog, 'Запустить правило').press('Enter')
  await expect(dialog).toContainText('Выполнено действий · 1', { timeout: 20000 })
  await dialog.getByRole('button', { name: 'Закрыть', exact: true }).last().press('Enter')
  await expect(page.getByText('Проверено правило ' + issue.key, { exact: true })).toHaveCount(1)
  await page.goto(pagePath)
  await btn(record, 'Журнал запусков').press('Enter')
  await dialog.getByRole('button', { name: /Выполнено действий/ }).press('Enter')
  await expect(dialog).toContainText('Добавить комментарий')
  await page.keyboard.press('Escape')
  await btn(record, 'Выключить').press('Enter')
  await btn(dialog, 'Выключить').press('Enter')
  await expect(record).toContainText('Выключено')
  await page.reload()
  await expect(btn(record, 'Запустить правило')).toHaveCount(0)
})

test('X1-01 X1-02 B2-05: расписание, две ветви и явное разрешение конфликта', async ({ page }) => {
  const { project, pagePath, call } = await setup(page, 'SHE')
  await page.goto(pagePath)
  await btn(page, 'Новое правило').press('Enter')
  await page.getByRole('button', { name: /Контроль сроков/ }).press('Enter')
  const editor = page.getByRole('dialog')
  await expect(editor.getByLabel('Время', { exact: true })).toHaveValue('09:00')
  await expect(editor.getByLabel('Какие задачи выбрать (JQL)')).toHaveValue(
    'due < startOfDay() AND statusCategory != Done',
  )
  await expect(
    editor
      .getByRole('group', { name: 'Порядок выполнения' })
      .getByRole('button', { name: /Уведомить пользователя ·/ }),
  ).toHaveCount(2)
  await capture(page, 'rule-schedule')
  await btn(editor, 'Сохранить черновик').press('Enter')
  await expect(editor).toHaveCount(0)
  await btn(page, 'Изменить правило').press('Enter')
  const local = editor.getByLabel('Название правила', { exact: true })
  await local.fill('Проверка с двух устройств')
  const record = (await call<{ data: RuleDetail[] }>('/rules?project_id=' + project.id)).data[0]!
  await call('/rules/' + record.id, 'PATCH', { name: 'Изменено в соседнем окне' }, record.version)
  await btn(editor, 'Сохранить черновик').click()
  await expect(editor.getByRole('alert')).toContainText('Редакция изменилась')
  await expect(local).toHaveValue('Проверка с двух устройств')
  await expect(editor).toContainText('Изменено в соседнем окне')
  const apply = btn(editor, 'Заменить текущую редакцию')
  await expect(apply).toBeDisabled()
  await editor.getByRole('checkbox', { name: 'Заменить текущую редакцию' }).press('Space')
  await apply.press('Enter')
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('article')).toContainText('Проверка с двух устройств')
})

test('X1-06: настройка, приостановка и отмена повторения с 31-го числа', async ({ page }) => {
  const { issue, cardPath, call } = await setup(page, 'RECUR')
  await page.goto(cardPath)
  const open = btn(page, 'Повторение задачи')
  await open.press('Enter')
  const dialog = page.getByRole('dialog', { name: /Повторение задачи/ })
  await expect(dialog).toContainText('Исходная дата')
  await dialog.getByRole('combobox', { name: 'Период', exact: true }).selectOption('MONTH')
  await dialog.getByLabel('Исходная дата', { exact: true }).fill('2099-01-31')
  await dialog.getByLabel('Дата окончания включительно').fill('2099-01-01')
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(btn(dialog, 'Сохранить')).toBeDisabled()
  await dialog.getByLabel('Дата окончания включительно').fill('2099-05-01')
  await dialog.getByRole('checkbox', { name: 'Копировать дочерние задачи' }).press('Space')
  await capture(page, 'recurrence')
  await btn(dialog, 'Сохранить').click()
  await expect(dialog).toHaveCount(0)
  const get = async () =>
    (await call<{ recurrence: Recurrence | null }>('/issues/' + issue.id + '/recurrence')).recurrence
  expect(await get()).toMatchObject({
    frequency: 'MONTH',
    anchor_date: '2099-01-31',
    include_children: true,
    paused: false,
  })
  await open.press('Enter')
  await expect(dialog).toContainText('Следующая копия')
  await btn(dialog, 'Приостановить').press('Enter')
  await expect(dialog).toHaveCount(0)
  expect((await get())?.paused).toBe(true)
  await open.press('Enter')
  await btn(dialog, 'Продолжить').press('Enter')
  await expect(dialog).toHaveCount(0)
  expect((await get())?.paused).toBe(false)
  await open.press('Enter')
  await btn(dialog, 'Отменить повторение').press('Enter')
  const confirm = page.getByRole('dialog', { name: 'Отменить повторение' })
  await btn(confirm, 'Отменить повторение').press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(await get()).toBe(null)
})
