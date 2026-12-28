import { expect, test, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

const button = (within: Page | Locator, name: string) => within.getByRole('button', { name, exact: true })
test('W5-05: архив задачи, корзина, возврат подзадач одной операции и срок восстановления', async ({
  page,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'TRSHM' : 'TRSHD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Обслуживание ' + key,
    kind: 'SOFTWARE',
    template: 'SCRUM',
  })
  const add = (level: number, summary: string, parent_id?: string) =>
    call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      summary,
      parent_id,
      type_id: project.types.find((t) => t.level === level)!.id,
    })
  const parent = await add(0, 'Сверить поставку')
  const child = await add(-1, 'Проверить номер партии', parent.id)
  const open = () => page.goto('/t/north/i/' + parent.key, { waitUntil: 'domcontentloaded' })
  const dialog = (name: string) => page.getByRole('dialog', { name, exact: true })
  const list = dialog('Архив и корзина')
  await open()
  await button(page, 'В архив').click()
  await button(dialog('В архив'), 'В архив').click()
  await expect(list.getByText('Вместе с родителем')).toBeVisible()
  await expect(list.getByRole('link', { name: child.key })).toBeVisible()
  await button(list, 'Вернуть из архива ' + parent.key).click()
  await button(dialog('Вернуть из архива'), 'Вернуть из архива').click()
  await expect(list.getByText('Пока здесь нет задач')).toBeVisible()
  await open()
  await button(page, 'В корзину').click()
  await expect(dialog('В корзину')).toContainText('30 суток')
  await button(dialog('В корзину'), 'В корзину').click()
  await expect(list.getByText(/Восстановление до/)).toHaveCount(2)
  await expect(list.getByRole('link')).toHaveCount(0)
  expect(await list.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: test.info().outputPath('trash.png'), animations: 'disabled' })
  await button(list, 'Закрыть').click()
  await button(page, 'Архив и корзина').click()
  await button(list, 'Корзина').click()
  await button(list, 'Восстановить ' + parent.key).click()
  await button(dialog('Восстановить'), 'Восстановить').click()
  await expect(list.getByText('Пока здесь нет задач')).toBeVisible()
  await open()
  await expect(page.getByText(child.summary, { exact: true })).toBeVisible()
})
