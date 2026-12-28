import { expect, test, type Page } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { origin, signIn } from './m1-api.js'

const auditPath = '/t/north/admin/audit'

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const overflow = await page.evaluate(() => {
    const elements = [document.documentElement, ...document.querySelectorAll('dialog[open],main,.page')]
    return Math.max(...elements.map((item) => item.scrollWidth - item.clientWidth))
  })
  expect(overflow, 'Страница и диалог должны помещаться по ширине экрана').toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

test('X3-01 B2-05: переименование проекта, фильтры журнала, подробности и отказ для участника', async ({
  page,
  browser,
}) => {
  const mobile = test.info().project.name === 'mobile'
  const { call, me } = await signIn(page, 'owner@north.test')
  const key = mobile ? 'AUDM' : 'AUDD'
  const name = 'Выпуск каталога ' + key
  const renamed = 'Подготовка каталога ' + key
  const project = await call<ProjectDetail>('/projects', 'POST', {
    name,
    key,
    kind: 'BUSINESS',
    template: 'STANDARD',
  })
  await page.goto('/t/north/p/' + key + '/settings')
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Изменить проект' }).click()
  const dialog = page.getByRole('dialog')
  const field = dialog.getByRole('textbox', { name: /^Название проекта/ })
  await expect(field).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  await expect(dialog.getByRole('textbox', { name: /^Ключ проекта/ })).toHaveCount(0)
  await field.fill(' ')
  await field.press('Enter')
  await expect(dialog.getByRole('alert')).toContainText('Введите название')
  await field.fill(renamed)
  await field.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(main.getByRole('heading', { name: renamed, exact: true })).toBeVisible()

  if (mobile) await page.getByRole('button', { name: 'Открыть меню' }).click()
  await page
    .getByRole('navigation', { name: 'Основная навигация' })
    .getByRole('link', { name: 'Журнал аудита' })
    .click()
  await expect(page).toHaveURL(origin + auditPath)
  await expect(main.getByRole('heading', { name: 'Журнал аудита' })).toBeVisible()
  await main.getByRole('button', { name: 'Фильтры' }).click()
  const from = main.getByLabel(/^С даты/)
  const to = main.getByLabel(/^По дату/)
  const actor = main.getByRole('textbox', { name: 'ID пользователя' })
  const target = main.getByRole('textbox', { name: 'ID объекта' })
  const action = main.getByRole('textbox', { name: 'Действие' })
  const apply = main.getByRole('button', { name: 'Применить' })
  await target.fill('неизвестный')
  await apply.click()
  await expect(main.getByRole('alert')).toHaveText('Укажите корректный UUID.')
  await expect(target).toBeFocused()
  await target.fill(project.id)
  await actor.fill(me.user.id)
  await action.fill('project.updated')
  await main.getByRole('textbox', { name: 'Тип объекта' }).fill('project')
  await from.fill('2030-01-01T10:00')
  await to.fill('2029-01-01T10:00')
  await apply.click()
  await expect(main.getByRole('alert')).toContainText('Начало периода')
  await to.fill('2030-01-01T10:00')
  await apply.click()
  await expect(main.getByRole('alert')).toHaveText('Начало периода должно быть раньше окончания.')
  await from.fill('2020-01-01T00:00')
  await to.fill('2100-01-01T00:00')
  await apply.click()
  await expect(page).toHaveURL((url) => url.searchParams.get('target_id') === project.id)
  await page.reload()
  await expect(target).toHaveValue(project.id)
  await expect(actor).toHaveValue(me.user.id)
  await expect(from).toHaveValue('2020-01-01T00:00')
  await expect(to).toHaveValue('2100-01-01T00:00')
  const item = main.getByRole('button', { name: /project\.updated/ })
  await expect(item).toHaveCount(1)
  await expect(main.getByRole('button', { name: /project\.created/ })).toHaveCount(0)
  await capture(page, 'audit-filtered')
  await item.press('Enter')
  await expect(dialog.getByRole('heading', { name: 'Подробности события' })).toBeVisible()
  await expect(dialog.getByText('Успешно', { exact: true })).toBeVisible()
  await expect(dialog.getByText(project.id, { exact: true })).toBeVisible()
  await expect(dialog.getByText(me.user.id, { exact: true })).toBeVisible()
  await expect(dialog.getByText('Код для поддержки')).toBeVisible()
  const diff = dialog.locator('pre')
  await expect(diff).toContainText(name)
  await expect(diff).toContainText(renamed)
  await expect(diff).not.toContainText(/password|csrf|secret/i)
  await capture(page, 'audit-details')
  await page.keyboard.press('Escape')
  await expect(item).toBeFocused()
  await action.fill('project.unknown')
  await apply.click()
  await expect(main.getByText('Нет событий по этим условиям')).toBeVisible()
  await main.getByRole('button', { name: 'Сбросить', exact: true }).first().click()
  await expect(page).toHaveURL(origin + auditPath)
  await expect(main.getByRole('button', { name: /project\.created/ }).first()).toBeVisible()

  const member = await browser.newPage({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: mobile,
    hasTouch: mobile,
  })
  try {
    await signIn(member, 'ivan@north.test')
    await member.goto(auditPath + '?target_id=' + project.id)
    await expect(member.getByRole('main').getByRole('alert')).toContainText(
      'Для этого действия не хватает прав',
    )
    await expect(member.getByRole('link', { name: 'Журнал аудита' })).toHaveCount(0)
    await expect(member.getByText(renamed, { exact: true })).toHaveCount(0)
  } finally {
    await member.close()
  }
})

test('B1-01 B2-05: профиль сохраняет часовой пояс, последний владелец не может покинуть организацию', async ({
  page,
}) => {
  const { me } = await signIn(page, 'owner@north.test')
  await page.getByRole('button', { name: /^Мой профиль · / }).click()
  await page.getByRole('banner').getByRole('link', { name: 'Мой профиль' }).click()
  await expect(page).toHaveURL(origin + '/t/north/profile')
  const main = page.getByRole('main')
  const dialog = page.getByRole('dialog')
  const edit = main.getByRole('button', { name: 'Настроить профиль' })
  await edit.click()
  const name = dialog.getByLabel(/^Имя и фамилия/)
  const zone = dialog.getByLabel(/^Часовой пояс/)
  const save = dialog.getByRole('button', { name: 'Сохранить' })
  await expect(name).toBeFocused()
  await expect(save).toBeDisabled()
  await name.fill(' ')
  await save.click()
  await expect(dialog.getByRole('alert')).toHaveText('Введите имя.')
  await name.fill(me.user.name)
  await zone.fill('Mars/Phobos')
  await save.click()
  await expect(zone).toBeFocused()
  await expect(dialog.getByRole('alert')).toContainText('Выберите часовой пояс из списка')
  const updated = me.user.timezone === 'Europe/Moscow' ? 'UTC' : 'Europe/Moscow'
  await zone.fill(updated)
  await save.click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(main.getByText(updated, { exact: true })).toBeVisible()
  await edit.click()
  await zone.fill(me.user.timezone)
  await save.click()
  await expect(dialog).toHaveCount(0)
  await expect(main.getByText(me.user.timezone, { exact: true })).toBeVisible()

  const leave = main.getByRole('button', { name: 'Покинуть организацию' })
  await leave.click()
  const input = dialog.getByRole('textbox')
  const submit = dialog.getByRole('button', { name: 'Подтвердить выход' })
  await expect(dialog.getByText(/Изменится одно членство/)).toBeVisible()
  await input.fill('South')
  await expect(submit).toBeDisabled()
  await input.fill('North')
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'DELETE' && r.url().includes('/members/')),
    submit.click(),
  ])
  expect(response.status()).toBe(409)
  expect((await response.json()).code).toBe('LAST_OWNER')
  await expect(dialog.getByRole('alert')).toContainText('хотя бы один активный владелец')
  await capture(page, 'last-owner')
  await dialog.getByRole('button', { name: 'Отмена' }).click()
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(main.getByRole('link').filter({ has: page.getByLabel('Текущая организация') })).toContainText(
    'North',
  )
})
