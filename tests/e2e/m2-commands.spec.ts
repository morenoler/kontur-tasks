import { expect, test } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

test('B2-04 палитра команд, помощь, повторная проверка прав и свободный ввод', async ({ page }) => {
  const { call, root } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'CMDM' : 'CMDD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Команды ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  await page.goto('/t/north/p/' + key + '/summary')
  await expect(page.getByRole('heading', { name: project.name })).toBeVisible()
  const palette = page.getByRole('dialog', { name: 'Палитра команд' })
  const input = palette.getByRole('combobox')
  await page.keyboard.press('Control+k')
  await expect(input).toBeFocused()
  await input.fill('нет так')
  await expect(palette.getByText('Команды не найдены')).toBeVisible()
  await input.fill('Настройки ' + key)
  await expect(palette.getByRole('option')).toHaveCount(1)
  const permissions = '**' + root + '/permissions?project_id=' + project.id
  await page.route(permissions, (route) => route.fulfill({ json: { permissions: ['project.view'] } }), {
    times: 1,
  })
  await input.press('Enter')
  await expect(palette.getByRole('alert')).toBeVisible()
  await expect(page).toHaveURL(/\/summary$/)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+k')
  await input.fill('Доска ' + key)
  await expect(palette.getByRole('option')).toHaveCount(1)
  await input.press('ArrowDown')
  await input.press('Enter')
  await expect(page).toHaveURL(new RegExp('/p/' + key + '/board\\?board_id='))
  await expect(palette).toHaveCount(0)
  await page.keyboard.press('?')
  const help = page.getByRole('dialog', { name: 'Горячие клавиши' })
  await expect(help).toContainText('Палитра команд')
  await page.keyboard.press('Escape')
  await page.keyboard.press('/')
  const search = page.getByRole('searchbox', { name: 'Поиск задач и проектов' })
  await expect(search).toBeFocused()
  await page.keyboard.press('/')
  await page.keyboard.press('?')
  await expect(search).toHaveValue('/?')
  await expect(help).toHaveCount(0)
  await search.press('Escape')
  await page.locator('.account-toggle').click()
  await page.getByRole('button', { name: 'Палитра команд' }).click()
  await expect(input).toBeFocused()
  await input.fill('Создать задачу')
  await input.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Создать задачу' })).toBeVisible()
})

test('B2-04 участник без прав управления не видит закрытые команды', async ({ page }) => {
  await signIn(page, 'ivan@north.test')
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: 'Палитра команд' })
  await expect(palette.getByRole('option', { name: 'Моя работа' })).toBeVisible()
  await expect(palette.getByRole('option', { name: 'Создать проект' })).toHaveCount(0)
  await expect(palette.getByRole('option', { name: /Настройки проекта.*SHOP/ })).toHaveCount(0)
  await expect(palette.getByRole('option', { name: /Журнал аудита/ })).toHaveCount(0)
})
