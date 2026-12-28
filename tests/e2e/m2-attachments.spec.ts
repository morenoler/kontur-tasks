import { readFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { signIn, origin } from './m1-api.js'
import type { IssueDetail, ProjectDetail, IssueComment } from '../../packages/contracts/src/types.js'
import type { Attachment } from '../../packages/contracts/src/attachments.js'

const byName = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const file = {
  name: 'План поставки.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Сверить количество и срок'),
}
async function setup(page: Page, id: string) {
  const session = await signIn(page)
  const key = id + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Поставка ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const base = '/projects/' + p.id
  const issue = await session.call<IssueDetail>(base + '/issues', 'POST', {
    summary: 'Согласовать план',
    type_id: p.types[0]!.id,
  })
  return { ...session, p, base, issue, path: '/t/north/i/' + issue.key }
}
async function choose(page: Page, trigger: Locator, files: (typeof file)[]) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()])
  await picker.setFiles(files)
}

test('Q1-03 W2-03: файл в карточке, перетаскивание, ограничение выбора, скачивание и ссылка', async ({
  page,
}) => {
  const { path, root, issue } = await setup(page, 'UPL')
  await page.goto(path)
  const panel = page.getByRole('region', { name: 'Вложения', exact: true })
  const add = byName(panel, 'Добавить файлы')
  await expect(add).toBeVisible()
  await choose(
    page,
    add,
    Array.from({ length: 11 }, (_, i) => ({ ...file, name: i + '.txt' })),
  )
  await expect(panel.getByRole('alert')).toContainText('10')
  await choose(page, add, [file, { ...file, name: 'Макет.png' }])
  const download = byName(panel, 'Скачать · ' + file.name)
  await expect(download).toBeVisible()
  await expect(panel).toContainText('Содержимое не соответствует формату')
  await expect(byName(panel, 'Скачать · Макет.png')).toHaveCount(0)
  // WebKitGTK may replace spaces with underscores after receiving the
  // original name. Verify both application boundaries before platform handling.
  const offered = await page.evaluateHandle(() => {
    const observed = { name: '' }
    function capture(event: MouseEvent) {
      if (!(event.target instanceof HTMLAnchorElement) || !event.target.download) return
      observed.name = event.target.download
      document.removeEventListener('click', capture, true)
    }
    document.addEventListener('click', capture, true)
    return observed
  })
  const [saved, fileResponse] = await Promise.all([
    page.waitForEvent('download'),
    page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith('/content')),
    download.click(),
  ])
  expect(fileResponse.headers()['content-disposition']).toContain(
    "filename*=UTF-8''" + encodeURIComponent(file.name),
  )
  expect((await offered.jsonValue()).name).toBe(file.name)
  await offered.dispose()
  const gtk = process.platform === 'linux' && page.context().browser()?.browserType().name() === 'webkit'
  expect(gtk ? [file.name, file.name.replaceAll(' ', '_')] : [file.name]).toContain(saved.suggestedFilename())
  expect(await readFile(await saved.path())).toEqual(file.buffer)
  const drop = await page.evaluateHandle(() => {
    const dt = new DataTransfer()
    dt.items.add(new File(['день,поставка\nпт,20'], 'Пятница.csv', { type: 'text/csv' }))
    return dt
  })
  await panel.dispatchEvent('drop', { dataTransfer: drop })
  await expect(byName(panel, 'Скачать · Пятница.csv')).toBeVisible()
  await byName(panel, 'Добавить ссылку').click()
  const dialog = page.getByRole('dialog', { name: 'Ссылка на документ или видео' })
  await dialog.getByLabel('Название', { exact: true }).fill('Запись встречи')
  const address = dialog.getByLabel('Адрес HTTPS', { exact: true })
  await address.fill('http://example.invalid/')
  await byName(dialog, 'Добавить').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await address.fill('https://example.invalid/watch')
  await byName(dialog, 'Добавить').click()
  await expect(dialog).toBeHidden()
  const link = panel.getByRole('link', { name: 'Запись встречи' })
  await expect(link).toHaveAttribute('href', 'https://example.invalid/watch')
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await link.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath('attachments.png'), animations: 'disabled' })
  await byName(panel, 'Удалить вложение · ' + file.name).press('Enter')
  const confirm = page.getByRole('dialog', { name: 'Удалить вложение?' })
  await expect(confirm).toContainText(file.name)
  await byName(confirm, 'Удалить').press('Enter')
  await expect(confirm).toBeHidden()
  await expect(download).toHaveCount(0)
  const response = await page.request.get(root + '/issues/' + issue.id + '/attachments')
  expect((await response.json()).data).toHaveLength(3)
})

test('B1-05 AC-B1-02 AC-W2-03 W2-03: файл внутреннего комментария скрывается вместе с правом на заметки', async ({
  page,
  browser,
}) => {
  const { path, call, root, base, p, me, issue } = await setup(page, 'UPN')
  const other = await browser.newPage({ baseURL: origin, locale: 'ru-RU', viewport: page.viewportSize() })
  try {
    const colleague = await signIn(other, 'ivan@north.test')
    await call(
      base + '/members',
      'PUT',
      {
        members: [
          { user_id: me.user.id, role: 'project_admin' },
          { user_id: colleague.me.user.id, role: 'member' },
        ],
      },
      p.version,
    )
    const policy = (version: number, users: string[]) =>
      call(
        base + '/permission-scheme',
        'PUT',
        {
          bindings: [],
          grants: users.map((user_id) => ({
            subject: { user_id },
            effect: 'ALLOW',
            action: 'comment.internal',
          })),
        },
        version,
      )
    await policy(1, [me.user.id, colleague.me.user.id])
    const url = '/issues/' + issue.id
    const note = await call<IssueComment>(url + '/comments', 'POST', {
      visibility: 'INTERNAL',
      body: 'Закрытый расчёт',
    })
    await Promise.all([page.goto(path), other.goto(path)])
    const row = (p: Page) => p.locator('.comment.internal').filter({ hasText: note.body })
    await expect(row(other)).toBeVisible()
    await choose(page, byName(row(page), 'Добавить файлы к комментарию'), [file])
    const download = 'Скачать · ' + file.name
    await expect(byName(row(page), download)).toBeVisible()
    await expect(byName(row(other), download)).toBeVisible()
    const list = await call<{ data: Attachment[] }>(url + '/attachments?comment_id=' + note.id)
    const direct = root + '/attachments/' + list.data[0]!.id + '/content'
    expect((await other.request.get(direct)).status()).toBe(200)
    await policy(2, [me.user.id])
    await expect(row(other)).toHaveCount(0, { timeout: 15000 })
    await expect(other.getByText(file.name)).toHaveCount(0)
    expect((await other.request.get(direct)).status()).toBe(404)
    await expect(byName(row(page), download)).toBeVisible()
  } finally {
    await other.close()
  }
})
