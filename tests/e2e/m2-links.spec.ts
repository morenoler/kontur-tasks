import { test, expect } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('W1-06 W1-03 W2-02 B2-05 поиск связанной задачи, обратная подпись, отмена и удаление', async ({
  page,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'LINKM' : 'LINKD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Связи заказов',
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const create = (summary: string) =>
    call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      type_id: project.types.find((t) => t.code === 'TASK')!.id,
      summary,
    })
  const first = await create('Возврат билета')
  const second = await create('Зачисление оплаты')
  await page.goto('/t/north/i/' + first.key)
  const links = page.getByRole('region', { name: 'Связанные задачи' })
  const open = links.getByRole('button', { name: 'Связать задачу' })
  await open.press('Enter')
  const form = page.getByRole('dialog', { name: 'Связать задачу' })
  const search = form.getByRole('searchbox')
  await expect(search).toBeFocused()
  await search.fill(first.key)
  await expect(form.getByRole('status')).toContainText('Подходящих задач нет')
  await search.fill('Зачисление оплаты')
  await form.getByRole('button').filter({ hasText: second.key }).press('Enter')
  await form.getByLabel('Тип связи').selectOption('BLOCKS')
  const save = form.getByRole('button', { name: 'Связать задачу' })
  await expect(save).toBeEnabled()
  await save.press('Enter')
  await expect(form).toHaveCount(0)
  const peer = links.getByRole('link')
  await expect(peer).toContainText('Блокирует')
  await expect(peer).toContainText(second.key)
  await expect(links.getByRole('link')).toHaveCount(1)
  await open.press('Enter')
  await search.fill(second.key.toLowerCase())
  await form.getByRole('button').filter({ hasText: second.key }).press('Enter')
  await form.getByLabel('Тип связи').selectOption('BLOCKS')
  await expect(form.getByRole('alert')).toContainText('Такая связь уже есть')
  await expect(save).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await peer.press('Enter')
  await expect(page.getByRole('heading', { name: second.summary })).toBeVisible()
  await expect(peer).toContainText('Заблокирована задачей')
  const unlink = links.getByRole('button', { name: 'Удалить связь · ' + first.key })
  await unlink.press('Enter')
  const confirm = page.getByRole('dialog', { name: 'Удалить связь' })
  await expect(confirm).toContainText('Обе задачи сохранятся')
  await confirm.getByRole('button', { name: 'Отмена' }).click()
  await expect(peer).toHaveCount(1)
  await unlink.press('Enter')
  await confirm.getByRole('button', { name: 'Удалить связь', exact: true }).click()
  await expect(links).toContainText('Нет связанных задач')
  await page.getByRole('button', { name: 'История', exact: true }).click()
  await expect(page.locator('.history-feed').getByRole('link', { name: first.key })).toHaveCount(2)
  expect((await call<IssueDetail>('/issues/' + first.id)).links).toEqual([])
  expect((await call<IssueDetail>('/issues/' + second.id)).version).toBe(3)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1)
})
