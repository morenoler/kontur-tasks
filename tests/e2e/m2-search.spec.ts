import { test, expect } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('W4-02 W4-03 W4-04 AC-W4-01: числовое условие, версии, метки и история исполнителя сохраняются при сортировке', async ({
  page,
}) => {
  const { call, me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'QMOB' : 'QDESK'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Приёмка поиска ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const path = '/projects/' + project.id
  const version = await call<{ id: string }>(path + '/releases', 'POST', { name: '5.1' })
  const type_id = project.types.find((t) => t.level === 0)!.id
  const card = await call<IssueDetail>(path + '/issues', 'POST', {
    type_id,
    summary: 'Перевод по номеру',
    points: 3.5,
    labels: ['Оплата', 'QR'],
    assignee_id: me.user.id,
  })
  await call(
    '/issues/' + card.id + '/releases',
    'PUT',
    { fix_ids: [version.id], affects_ids: [] },
    card.version,
  )
  await call(path + '/issues', 'POST', { type_id, summary: 'Исправить экран', points: 1 })
  await page.goto('/t/north/search', { waitUntil: 'domcontentloaded' })
  const main = page.getByRole('main')
  const button = (name: string) => main.getByRole('button', { name, exact: true })
  const first = main.getByRole('group', { name: 'Условие 1' })
  await first.getByLabel('Поле').selectOption('project')
  await first.getByLabel('Значение · Проект').selectOption(key)
  await button('Условие').click()
  const second = main.getByRole('group', { name: 'Условие 2' })
  await second.getByLabel('Поле').selectOption('points')
  await second.getByLabel('Оператор').selectOption('>=')
  await second.getByLabel('Значение · Баллы').fill('3,5')
  await button('Найти').press('Enter')
  const table = main.getByRole('table', { name: 'Список задач' })
  await expect(table.getByRole('link', { name: card.key })).toHaveCount(1)
  await expect(table.getByRole('row')).toHaveCount(2)
  await button('JQL').click()
  const editor = main.getByLabel('Запрос JQL')
  await expect(editor).toHaveValue('project = "' + key + '" AND points >= 3.5')
  const jql =
    'project = ' +
    key +
    ' AND labels in ("оплата", cash) AND fixVersion = "5.1" AND assignee WAS currentUser() AFTER -1h'
  await editor.fill(jql)
  await button('Найти').press('Enter')
  await expect(button('Конструктор')).toBeDisabled()
  await expect(table.getByRole('link', { name: card.key })).toHaveCount(1)
  await button('Столбцы').click()
  for (const name of ['Баллы', 'Метки', 'Версия исправления']) {
    const toggle = main.getByRole('checkbox', { name })
    await toggle.press('Space')
    await expect(toggle).toBeChecked()
  }
  await page.keyboard.press('Escape')
  await expect(table.getByText('3,5', { exact: true })).toBeVisible()
  await expect(table.getByText('QR, Оплата', { exact: true })).toBeVisible()
  await expect(table.getByText('5.1', { exact: true })).toBeVisible()
  await table.getByRole('columnheader', { name: 'Баллы' }).getByRole('button').click()
  await expect(editor).toHaveValue(jql + ' ORDER BY points ASC')
  await expect(table.getByRole('row')).toHaveCount(2)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
})
