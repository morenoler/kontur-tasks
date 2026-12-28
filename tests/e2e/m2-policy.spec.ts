import { test, expect } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Group } from '../../packages/contracts/src/access.js'
import { signIn } from './m1-api.js'

test('B1-04 A3-03 схема прав, делегирование группе, проверка запрета и возврат версии', async ({ page }) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'POLM' : 'POLD'
  const staff = await call<{ data: { name: string; user_id: string }[] }>('/members')
  const ivan = staff.data.find((p) => p.name === 'Иван')!
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Управление заказами ' + key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  const group = await call<Group>('/groups', 'POST', { name: 'Закупки ' + key, user_ids: [ivan.user_id] })
  const path = '/projects/' + project.id + '/permission-scheme'
  await page.goto('/t/north/p/' + key + '/settings')
  const panel = page.getByRole('region', { name: 'Схема разрешений' })
  const open = panel.getByRole('button', { name: 'Настроить права' })
  await expect(open).toBeEnabled()
  await open.press('Enter')
  const form = page.getByRole('dialog', { name: 'Схема разрешений' })
  await form.getByLabel('Кому назначить роль').selectOption({ label: group.name })
  await form.getByLabel('Проектная роль').selectOption('member')
  await form.getByRole('button', { name: 'Назначить роль' }).click()
  await form.getByLabel('Для кого действует правило').selectOption({ label: group.name })
  await form.getByRole('combobox', { name: 'Действие', exact: true }).selectOption('issue.edit')
  await form.getByLabel('Решение').selectOption('DENY')
  await form.getByRole('button', { name: 'Добавить правило' }).click()
  const review = form.getByRole('button', { name: 'Проверить изменения' })
  const publish = form.getByRole('button', { name: 'Опубликовать' })
  await review.click()
  await expect(form).toContainText('Запретить · Изменять задачи')
  expect((await call<{ version: number }>(path)).version).toBe(1)
  await form.getByRole('button', { name: 'Назад' }).click()
  await review.press('Enter')
  await expect(publish).toBeEnabled()
  await publish.press('Enter')
  await expect(form).toHaveCount(0)
  await expect(panel).toContainText('Версия 2')
  await panel.getByLabel('Проверить права').selectOption({ label: ivan.name })
  await expect(panel.getByRole('status')).toContainText('Создавать задачи')
  await expect(panel.getByRole('status')).not.toContainText('Изменять задачи')
  const version2 = await call<ProjectDetail>('/projects/' + project.id)
  expect(version2.direct_members?.map((m) => m.id)).toEqual([project.members[0]!.id])
  expect(version2.members.some((m) => m.id === ivan.user_id)).toBeTruthy()
  await open.click()
  await form.getByLabel('Прежняя версия').fill('1')
  await form.getByRole('button', { name: 'Загрузить версию' }).click()
  await expect(form).toContainText('Действуют стандартные права')
  await review.click()
  await publish.click()
  await expect(panel).toContainText('Версия 3')
  expect((await call<ProjectDetail>('/projects/' + project.id)).members).toHaveLength(1)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
  ).toBeLessThanOrEqual(1)
})
