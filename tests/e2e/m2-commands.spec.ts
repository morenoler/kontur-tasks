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

test('B2-03 B2-04 W1-01: прямая ссылка за первой страницей каталога сохраняет проект для C и палитры', async ({
  page,
}) => {
  const { call, root } = await signIn(page)
  const suffix = test.info().project.name === 'mobile' ? 'M' : 'D'
  const create = (key: string) =>
    call<ProjectDetail>('/projects', 'POST', {
      key: key + suffix,
      name: 'Распределение заказов ' + key + suffix,
      kind: 'SOFTWARE',
      template: 'SCRUM',
    })
  const first = await create('PEA')
  const second = await create('PEB')
  // Keep the real pagination, responses and permission checks, using a one-row page.
  const list = await call<{ data: ProjectDetail[]; has_more: boolean }>('/projects?limit=1')
  expect(list.has_more).toBe(true)
  const project = list.data[0]!.id === first.id ? second : first
  await page.route(
    (url) => url.pathname === root + '/projects' && url.searchParams.get('limit') === '100',
    async (route) => {
      const next = new URL(route.request().url())
      next.searchParams.set('limit', '1')
      await route.continue({ url: next.toString() })
    },
  )
  const url = '/t/north/p/' + project.key
  const detail = page.waitForResponse(
    (r) => new URL(r.url()).pathname === root + '/projects/by-key/' + project.key,
  )
  await page.goto(url + '/summary')
  expect((await detail).status()).toBe(200)
  await expect(page.getByRole('heading', { name: project.name })).toBeVisible()
  const form = page.getByRole('dialog', { name: 'Создать задачу' })
  const field = form.getByRole('combobox', { name: 'Проект', exact: true })
  await page.keyboard.press('c')
  await expect(field).toHaveValue(project.id)
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  await page.locator('.create-global').click()
  await expect(field).toHaveValue(project.id)
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  const commands = page.getByRole('dialog', { name: 'Палитра команд' })
  const query = commands.getByRole('combobox')
  await page.keyboard.press('Control+k')
  await query.fill('Создать задачу')
  await query.press('Enter')
  await expect(field).toHaveValue(project.id)
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await query.fill('Бэклог ' + project.key)
  await expect(commands.getByRole('option')).toHaveCount(1)
  await query.press('Enter')
  await expect(
    page.getByRole('navigation', { name: 'Разделы проекта' }).getByRole('link', { name: 'Бэклог' }),
  ).toHaveAttribute('aria-current', 'page')
  expect(new URL(page.url()).searchParams.get('board_id')).toBe(project.board_id)
})
