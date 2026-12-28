import { test, expect } from '@playwright/test'
import type { ReleaseDetail } from '../../packages/contracts/src/releases.js'
import { checkPage } from './accessibility.js'
import { button, capture, setup } from './release-fixture.js'

test('P4-01 B2-05 Q1-08: конфликт правок версии показывает оба значения и сохраняет независимые изменения', async ({
  page,
}) => {
  const { base, release, call, dialog } = await setup(page, 'RDE')
  const original = await release('Лето')
  const path = '/releases/' + original.id
  await page.goto(base + '/releases')
  await button(page, 'Открыть ' + original.name).click()
  await button(page.locator('.release-sheet'), 'Изменить').click()
  const name = dialog.getByLabel('Название версии', { exact: true })
  const notes = dialog.getByRole('textbox', { name: 'Описание', exact: true })
  const start = dialog.getByLabel('Дата начала', { exact: true })
  const end = dialog.getByLabel('Дата выпуска', { exact: true })
  const submit = button(dialog, 'Сохранить')
  await name.fill('Релиз июля')
  await notes.fill('Мои заметки')
  await start.fill('2027-07-08')
  await call(path, 'PATCH', { name: 'Выездное тестирование', target_date: '2027-07-20' }, original.version)
  await submit.click()
  const compare = button(dialog, 'Сравнить изменения')
  await expect(compare).toBeVisible()
  await expect(submit).toBeDisabled()
  await page.route('**' + path + '?limit=1', (r) => r.abort('failed'), { times: 1 })
  await compare.click()
  await expect(button(dialog, 'Повторить')).toBeVisible()
  await expect(notes).toHaveValue('Мои заметки')
  await button(dialog, 'Повторить').click()
  const review = dialog.getByRole('region', { name: 'Изменения версии' })
  await expect(review).toContainText('Релиз июля')
  await expect(review).toContainText('Выездное тестирование')
  const apply = button(dialog, 'Обновить форму')
  await expect(apply).toBeDisabled()
  await expect(review.getByRole('radio')).toHaveCount(2)
  await checkPage(page)
  await capture(page, 'release-edit-conflict')
  const server = review.getByRole('radio', { name: /На сервере.*Выездное тестирование/ })
  await server.focus()
  await page.keyboard.press('Space')
  await apply.click()
  await expect(review).toHaveCount(0)
  await expect(name).toHaveValue('Выездное тестирование')
  await expect(notes).toHaveValue('Мои заметки')
  await expect(start).toHaveValue('2027-07-08')
  await expect(end).toHaveValue('2027-07-20')
  expect((await call<ReleaseDetail>(path)).release.description).toBe('')
  // Another write must still be checked against the updated revision.
  await call(path, 'PATCH', { description: 'Коллега', target_date: '2027-07-04' }, original.version + 1)
  await submit.click()
  await compare.click()
  await review.getByRole('radio', { name: /Мой вариант.*Мои заметки/ }).check()
  await apply.click()
  await expect(dialog.getByRole('alert')).toContainText('Дата выпуска не может быть раньше даты начала')
  await expect(submit).toBeDisabled()
  await end.fill('2027-07-29')
  const request = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith(path))
  await submit.click()
  const sent = await request
  expect(sent.postDataJSON()).toEqual({
    description: 'Мои заметки',
    start_date: '2027-07-08',
    target_date: '2027-07-29',
  })
  await expect(dialog).toHaveCount(0)
  const saved = (await call<ReleaseDetail>(path)).release
  expect(saved).toMatchObject({
    name: 'Выездное тестирование',
    description: 'Мои заметки',
    start_date: '2027-07-08',
    target_date: '2027-07-29',
    version: 4,
  })
})

test('P4-01 P4-03 B2-05: конфликт правок версии из-за состава не стирает даты, а после архива блокирует повтор', async ({
  page,
}) => {
  const { base, release, set, create, call, dialog } = await setup(page, 'RCL')
  const original = await release('Пилотная')
  const path = '/releases/' + original.id
  await page.goto(base + '/releases')
  await button(page, 'Открыть ' + original.name).click()
  await button(page.locator('.release-sheet'), 'Изменить').click()
  const end = dialog.getByLabel('Дата выпуска', { exact: true })
  const submit = button(dialog, 'Сохранить')
  const compare = button(dialog, 'Сравнить изменения')
  await end.fill('2027-06-15')
  await set(await create('Параллельная задача'), [original.id])
  await submit.click()
  await compare.click()
  await expect(dialog).toContainText('Поля не изменились')
  await expect(dialog.getByRole('radio')).toHaveCount(0)
  await button(dialog, 'Обновить форму').click()
  await expect(end).toHaveValue('2027-06-15')
  await call(path + '/archive', 'POST', {}, 2)
  await submit.click()
  await compare.click()
  await expect(dialog.getByRole('alert')).toContainText('Сохранить правки нельзя')
  await expect(submit).toBeDisabled()
  await expect(end).toHaveValue('2027-06-15')
  await expect(end).not.toBeEditable()
  await button(dialog, 'Отмена').click()
  await expect(dialog).toHaveCount(0)
  const live = (await call<ReleaseDetail>(path)).release
  expect(live.archived_at).toBeTruthy()
  expect(live.target_date).toBeNull()
  expect(live.version).toBe(3)
})
