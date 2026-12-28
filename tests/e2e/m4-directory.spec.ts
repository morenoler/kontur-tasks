import { test, expect } from '@playwright/test'
import { origin, signIn } from './m1-api.js'

test('X3-02: администратор открывает каталог, выпускает ограниченный ключ один раз и отзывает его', async ({
  page,
}) => {
  await signIn(page, 'owner@north.test')
  const name = 'Управление персоналом ' + test.info().project.name
  await page.goto('/t/north/profile')
  await page.getByRole('link', { name: 'Корпоративный каталог', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Корпоративный каталог' })).toBeVisible()
  await expect(page.getByLabel('Адрес SCIM')).toHaveValue(/\/scim\/v2$/)
  await page.getByRole('button', { name: 'Выпустить ключ' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название подключения').fill(name)
  const issue = dialog.getByRole('button', { name: 'Выпустить ключ' })
  await expect(issue).toBeDisabled()
  await dialog.getByLabel('Читать пользователей').check()
  await dialog.getByLabel('Читать группы').check()
  await issue.click()
  await expect(dialog.getByText('Ключ выпущен')).toBeVisible()
  expect(
    await dialog
      .getByLabel('Ключ SCIM')
      .evaluate((element) => (element as HTMLInputElement).value.startsWith('kt_scim_')),
  ).toBe(true)
  await dialog.getByRole('button', { name: 'Готово' }).click()
  await page.reload()
  const row = page.getByRole('article', { name })
  await expect(row).toContainText('Действует')
  await expect(page.getByLabel('Ключ SCIM')).toHaveCount(0)
  await row.getByRole('button', { name: 'Отозвать ключ' }).click()
  await dialog.getByRole('button', { name: 'Отозвать ключ' }).click()
  await expect(row).toContainText('Отозван')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('directory.png') })
})
test('X3-02: личная привязка, вход через организацию и видимость только её рабочего пространства', async ({
  page,
}) => {
  await page.route('https://identity.example.test/authorize**', async (route) => {
    const params = new URL(route.request().url()).searchParams
    const destination = new URL(params.get('redirect_uri')!)
    expect(destination.origin).toBe(origin)
    expect(params.get('code_challenge_method')).toBe('S256')
    destination.searchParams.set('state', params.get('state')!)
    destination.searchParams.set('code', params.get('nonce') + '.' + params.get('code_challenge'))
    destination.searchParams.set('iss', 'https://identity.example.test')
    // WebKit cannot synthesize a 302 from an intercepted request. Visit the
    // external sign-in origin before navigating back, as in an interactive IdP.
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        '<!doctype html><title>Test IdP</title><script>location.replace(' +
        JSON.stringify(destination.href).replaceAll('<', '\\u003c') +
        ')</script>',
    })
  })
  await signIn(page, 'owner@north.test')
  await page.goto('/t/north/profile')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Привязать учётную запись').click()
  await expect(button('Отвязать учётную запись')).toBeVisible()
  await page.context().clearCookies()
  await page.goto('/login')
  await button('Вход через организацию').click()
  await page.getByLabel('Код организации').fill('north')
  await button('Продолжить вход').click()
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
  expect(
    (await (await page.request.get('/api/v1/me')).json()).tenants.map((t: { slug: string }) => t.slug),
  ).toEqual(['north'])
  await page.goto('/t/north/profile')
  await expect(page.getByText('Привязка доступна после входа с локальным паролем.')).toBeVisible()
  await expect(button('Отвязать учётную запись')).toHaveCount(0)
  await page.context().clearCookies()
  await signIn(page, 'owner@north.test')
  await page.goto('/t/north/profile')
  await button('Отвязать учётную запись').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Отвязать учётную запись' }).click()
  await expect(button('Привязать учётную запись')).toBeVisible()
})
