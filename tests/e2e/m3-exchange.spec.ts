import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
import type { OrganizationPolicy } from '../../packages/contracts/src/policy.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Connection } from '../../packages/contracts/src/integrations.js'
import { signIn } from './m1-api.js'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
async function fixture(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Обмен ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  return { call, me, key, project, type: project.types.find((t) => t.level === 0)!.id }
}
async function capture(page: Page, name: string) {
  expect(
    await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('dialog[open], .page, main')].every(
        (el) => el.scrollWidth - el.clientWidth < 2,
      ),
    ),
  ).toBe(true)
  await page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' })
}

test('W5-04 AC-W5-04: импорт из Jira, сопоставление неизвестных значений и повтор по тому же внешнему ключу', async ({
  page,
}) => {
  const { call, me, key, type } = await fixture(page, 'JIR')
  const path = '/organization/grants'
  const old = await call<OrganizationPolicy>(path)
  const granted = await call<OrganizationPolicy>(
    path,
    'PUT',
    {
      grants: [
        ...old.grants.filter(
          (g) => !(g.action === 'bulk.use' && 'user_id' in g.subject && g.subject.user_id === me.user.id),
        ),
        { action: 'bulk.use', effect: 'ALLOW', subject: { user_id: me.user.id } },
      ],
    },
    old.version,
  )
  try {
    const fixture = JSON.parse(await readFile('tests/fixtures/imports/jira.json', 'utf8'))
    fixture.issues[1].fields.type = 'Поручение'
    fixture.issues[1].fields.assignee = 'Сотрудник заказчика'
    const file = {
      name: 'Контур.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(fixture)),
    }
    const open = async () => {
      await page.goto('/t/north/p/' + key + '/list')
      await button(page, 'Из других систем').press('Enter')
      const form = page.getByRole('dialog', { name: 'Импорт из другой системы' })
      const source = form.getByRole('combobox', { name: 'Источник' })
      await expect(source.locator('option')).toHaveCount(6)
      await source.selectOption('JIRA')
      await form.getByLabel('Имя источника', { exact: true }).fill('Продукт')
      await form.locator('input[type=file]').setInputFiles(file)
      const preview = button(form, 'Проверить импорт')
      await expect(preview).toBeEnabled()
      await preview.press('Enter')
      await expect(form).toContainText('importance')
      await expect(preview).toBeDisabled()
      await form.getByRole('combobox', { name: 'Тип · Поручение' }).selectOption(type)
      await form.getByRole('combobox', { name: 'Исполнитель · Сотрудник заказчика' }).selectOption('skip')
      await capture(page, 'source-mapping')
      await preview.press('Enter')
      const modal = page.getByRole('dialog', { name: 'Предпросмотр' })
      await expect(modal).toContainText('importance')
      await modal.getByText('Перенос полей', { exact: true }).click()
      const report = modal.getByRole('table', { name: 'Перенос полей' })
      await expect(report.getByRole('row').filter({ hasText: 'summary' })).toContainText('Без изменений')
      await expect(report.getByRole('row').filter({ hasText: 'type' })).toContainText('Сопоставлено')
      await expect(report.getByRole('row').filter({ hasText: 'assignee' })).toContainText('Пропущено')
      await expect(report.getByRole('row').filter({ hasText: 'importance' })).toContainText('Пропущено')
      await capture(page, 'source-report')
      return modal
    }
    const modal = await open()
    await expect(modal).toContainText('Уже связаны · 0')
    await expect(modal).toContainText('Публикация каталога')
    await expect(modal).toContainText('Проверить фильтры')
    await button(modal, 'Подтвердить изменения').press('Enter')
    await expect(page.locator('.job-row[aria-current=true]')).toContainText('Выполнено', { timeout: 15000 })
    const parent = await call<IssueDetail>('/issues/by-key/' + key + '-1')
    await expect(await open()).toContainText('Уже связаны · 2')
    await button(modal, 'Назад').press('Enter')
    await expect(page.getByRole('combobox', { name: 'Тип · Поручение' })).toHaveValue(type)
    await button(page, 'Проверить импорт').press('Enter')
    await expect(modal).toContainText('Уже связаны · 2')
    await button(modal, 'Подтвердить изменения').press('Enter')
    await expect(page.locator('.job-row[aria-current=true]')).toContainText('Выполнено', { timeout: 15000 })
    const after = await call<{ data: unknown[] }>('/search', 'POST', {
      jql: 'project = ' + key,
      fields: ['key'],
    })
    expect(after.data).toHaveLength(2)
    expect((await call<IssueDetail>('/issues/by-key/' + key + '-2')).parent_id).toBe(parent.id)
  } finally {
    await call(path, 'PUT', { grants: old.grants }, granted.version)
  }
})

test('W5-04: новый формат выгрузки, диапазон и подтверждение Google Sheets без внешней отправки', async ({
  page,
}) => {
  const { call, me, project, key, type } = await fixture(page, 'XLS')
  const root = '/projects/' + project.id
  await call(root + '/issues', 'POST', { type_id: type, summary: 'Результаты отдела' })
  await call(
    root + '/permission-scheme',
    'PUT',
    { bindings: [], grants: [{ subject: { user_id: me.user.id }, effect: 'ALLOW', action: 'data.export' }] },
    1,
  )
  const connection = await call<Connection>('/connections', 'POST', {
    provider: 'SHEETS',
    name: 'Таблицы ' + key,
    external_account: 'Отдел ' + key,
    project_ids: [project.id],
    access_token: randomUUID(),
    scopes: ['write'],
  })
  try {
    await page.goto('/t/north/search?columns=status&jql=' + encodeURIComponent('project = ' + key))
    await page.getByRole('button', { name: /Экспорт CSV/ }).press('Enter')
    const dialog = page.getByRole('dialog', { name: /Экспорт CSV/ })
    const format = dialog.getByRole('combobox', { name: 'Формат файла' })
    await expect(format.locator('option')).toHaveCount(5)
    await format.selectOption('XLSX')
    await expect(dialog.getByLabel('Разделитель')).toHaveCount(0)
    await button(dialog, 'Подготовить файл').press('Enter')
    const job = page.locator('.job-row[aria-current=true]')
    await expect(job).toContainText('Выгрузка XLSX')
    const link = job.getByRole('link', { name: 'Скачать XLSX' })
    await expect(link).toBeVisible({ timeout: 15000 })
    const result = await page.request.get((await link.getAttribute('href'))!)
    expect(result.status()).toBe(200)
    expect((await result.body()).subarray(0, 2).toString()).toBe('PK')
    await button(job, 'Google Sheets').press('Enter')
    const sheet = page.getByRole('dialog', { name: 'Google Sheets' })
    await sheet.getByRole('combobox', { name: 'Подключение' }).selectOption(connection.id)
    await sheet.getByLabel('Идентификатор таблицы').fill('project_' + key)
    await sheet.getByLabel('Лист', { exact: true }).fill('План')
    await sheet.getByLabel('Первая ячейка').fill('z8')
    await button(sheet, 'Проверить диапазон').press('Enter')
    await expect(sheet).toContainText("'План'!Z8:AB9")
    await expect(sheet).toContainText('Отдел ' + key)
    await expect(sheet.getByRole('table')).toContainText('Результаты отдела')
    const confirm = button(sheet, 'Записать в таблицу')
    await expect(confirm).toBeDisabled()
    await capture(page, 'sheet-preview')
    await button(sheet, 'Назад').press('Enter')
    await expect(sheet.getByLabel('Первая ячейка')).toHaveValue('Z8')
    await button(sheet, 'Проверить диапазон').press('Enter')
    await sheet.getByRole('checkbox', { name: /замену данных/ }).press('Space')
    await confirm.press('Enter')
    await expect(sheet).toContainText('В очереди')
    await button(sheet, 'Обновить статус').click()
    await expect(sheet).toContainText('В очереди')
  } finally {
    await call('/connections/' + connection.id, 'DELETE', undefined, connection.version)
  }
})
