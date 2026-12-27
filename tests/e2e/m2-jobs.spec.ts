import { expect, test } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('A3-07 W5-03 B1-04 выгрузка CSV из поиска, фоновое задание, выбранные столбцы и защищённая ссылка', async ({
  page,
}) => {
  const { call, me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'CSVM' : 'CSVD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    name: 'Документация ' + key,
    key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const path = '/projects/' + project.id
  await call(path + '/issues', 'POST', { type_id: project.types[0]!.id, summary: '=Название; с формулой' })
  const url = '/t/north/search?columns=status&jql=' + encodeURIComponent('project = ' + key)
  await call(
    path + '/permission-scheme',
    'PUT',
    { bindings: [], grants: [{ subject: { user_id: me.user.id }, effect: 'ALLOW', action: 'data.export' }] },
    1,
  )
  await page.goto(url)
  await page.getByRole('button', { name: 'Экспорт CSV' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Экспорт CSV' })
  await expect(dialog).toContainText('project = ' + key)
  await dialog.getByLabel('Разделитель').selectOption(';')
  await dialog.getByRole('button', { name: 'Подготовить файл' }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Фоновые задания' })).toBeVisible()
  const job = page.locator('.job-row').first()
  await expect(job).toContainText('Выгрузка CSV')
  const link = job.getByRole('link', { name: 'Скачать CSV' })
  await expect(link).toBeVisible()
  const href = await link.getAttribute('href')
  const response = await page.request.get(href!)
  expect(response.status()).toBe(200)
  const contents = await response.text()
  expect(contents).toContain('"key";"summary";"status"')
  expect(contents).toContain(`"'=Название; с формулой"`)
  expect(contents).not.toContain('assignee')
  await page.reload()
  await expect(page.locator('.job-row').first().getByRole('link', { name: 'Скачать CSV' })).toHaveAttribute(
    'href',
    href!,
  )
  await call(path + '/permission-scheme', 'PUT', { bindings: [], grants: [] }, 2)
  expect((await page.request.get(href!)).status()).toBe(403)
  await page.goto('/t/north/admin/jobs')
  await expect(page.locator('.job-row').first()).toContainText('Выгрузка CSV')
  await expect(page.locator('.job-row').first().getByRole('link', { name: 'Скачать CSV' })).toHaveCount(0)
})
