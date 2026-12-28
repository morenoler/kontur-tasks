import { randomBytes } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const origin = process.env.KONTUR_E2E_ORIGIN ?? ''
const password = process.env.KONTUR_E2E_PASSWORD ?? ''
const mailbox = process.env.KONTUR_E2E_MAILBOX ?? ''
const owner = 'owner@north.test'

test.beforeAll(() => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !password || !mailbox) {
    throw new Error('Создайте тестовое окружение командой pnpm test:e2e --milestone M0.')
  }
})

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow, 'Страница не должна прокручиваться по горизонтали').toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

async function signIn(page: Page, email: string, value: string) {
  await page.goto('/login')
  await page.getByLabel('Рабочая почта', { exact: true }).fill(email)
  await page.getByLabel('Пароль', { exact: true }).fill(value)
  const [response] = await Promise.all([
    page.waitForResponse(origin + '/api/v1/auth/login'),
    page.getByRole('button', { name: 'Войти', exact: true }).click(),
  ])
  expect(response.status()).toBe(200)
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Мой профиль · / })).toBeVisible()
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: /^Мой профиль · / }).click()
  await page.getByRole('banner').getByRole('button', { name: 'Выйти' }).click()
  await expect(page.getByRole('heading', { name: 'Вход в рабочее пространство' })).toBeVisible()
}

async function openProfile(page: Page, organization: 'North' | 'South') {
  await page.getByRole('button', { name: /^Мой профиль · / }).click()
  await page.getByRole('banner').getByRole('link', { name: 'Мой профиль' }).click()
  await expect(page).toHaveURL(origin + '/t/' + organization.toLowerCase() + '/profile')
  const profile = page.getByRole('main')
  await expect(profile.getByRole('heading', { name: 'Мой профиль' })).toBeVisible()
  await expect(profile.getByText(owner, { exact: true })).toBeVisible()
  const current = profile.getByRole('link').filter({ has: page.getByLabel('Текущая организация') })
  await expect(current).toHaveCount(1)
  await expect(current).toContainText(organization)
}

async function navigation(page: Page) {
  if (test.info().project.name === 'mobile') {
    await page.getByRole('button', { name: 'Открыть меню' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
  }
}

async function switchOrganization(page: Page, organization: 'North' | 'South') {
  await navigation(page)
  await page.getByRole('button', { name: 'Сменить организацию' }).click()
  await page.getByRole('link', { name: new RegExp(organization + '$') }).click()
  await expect(page).toHaveURL(origin + '/t/' + organization.toLowerCase() + '/home')
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
}

async function openMembers(page: Page) {
  await navigation(page)
  await page.getByRole('link', { name: 'Участники', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Участники' })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Участники' })).toBeVisible()
}

async function mailLink(email: string, action: 'invite' | 'reset') {
  let link = ''
  await expect
    .poll(
      async () => {
        for (const file of await readdir(mailbox)) {
          if (!file.endsWith('.json')) continue
          const message = JSON.parse(await readFile(join(mailbox, file), 'utf8'))
          if (message.to === email && message.link.startsWith(origin + '/' + action + '#token=')) {
            link = message.link
            return true
          }
        }
        return false
      },
      { message: 'Письмо должно поступить в изолированный приёмник' },
    )
    .toBe(true)
  return link
}

async function changeAccess(page: Page, email: string, active: boolean) {
  const row = page.getByRole('row').filter({ hasText: email })
  await row.getByRole('button', { name: /^Управление доступом/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog
    .getByRole('combobox', { name: 'Доступ к организации' })
    .selectOption(active ? 'ACTIVE' : 'DISABLED')
  if (!active) {
    await expect(dialog.getByText(/потеряет доступ/)).toBeVisible()
    await capture(page, 'access-warning')
  }
  await dialog.getByRole('button', { name: active ? 'Сохранить' : 'Отключить доступ' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row.getByText(active ? 'Активен' : 'Отключён', { exact: true })).toBeVisible()
}

test('A1-01 B1-01 B1-02: вход, изоляция списков North и South, поиск и выход', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Вход в рабочее пространство' })).toBeVisible()
  await capture(page, 'login')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page.locator('#auth-email')).toBeFocused()
  await page.getByRole('button', { name: 'Язык интерфейса' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible()
  await page.getByRole('button', { name: 'Interface language' }).click()
  await signIn(page, owner, password)
  await expect(page).toHaveURL(origin + '/t/north/home')
  expect((await page.context().cookies()).some((cookie) => cookie.httpOnly)).toBe(true)
  const drawer = page.getByRole('button', { name: 'Открыть меню' })
  if (test.info().project.name === 'mobile') await expect(drawer).toBeVisible()
  else await expect(drawer).toBeHidden()
  await openProfile(page, 'North')
  await capture(page, 'profile')
  await switchOrganization(page, 'South')
  await openProfile(page, 'South')
  await openMembers(page)
  await expect(page.getByText('pavel@south.test')).toBeVisible()
  await expect(page.getByText('anna@north.test')).toHaveCount(0)
  await switchOrganization(page, 'North')
  await openMembers(page)
  await expect(page.getByText('anna@north.test')).toBeVisible()
  await expect(page.getByText('pavel@south.test')).toHaveCount(0)
  await capture(page, 'members')
  const memberSearch = page.getByRole('searchbox', { name: 'Поиск по имени или почте' })
  await memberSearch.fill('нет-такого-участника')
  await expect(page.getByText('Совпадений нет')).toBeVisible()
  await memberSearch.fill('Анна')
  await expect(page.getByText('anna@north.test')).toBeVisible()
  await expect(page.getByText('ivan@north.test')).toHaveCount(0)
  await signOut(page)
  await page.goto('/t/north/admin/members')
  await expect(page).toHaveURL(origin + '/login')
  await expect(page.getByText('anna@north.test')).toHaveCount(0)
})

test('B1-01 B1-02: отправка приглашения, регистрация, отключение и повторная выдача доступа', async ({
  page,
  browser,
}) => {
  const mobile = test.info().project.name === 'mobile'
  const email = mobile ? 'new-mobile@north.test' : 'new-desktop@north.test'
  const accountPassword = randomBytes(24).toString('base64url')
  await signIn(page, owner, password)
  await openMembers(page)
  await page.getByRole('button', { name: 'Пригласить', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Пригласить в организацию' })
  await dialog.getByRole('textbox').fill(email)
  await expect(dialog.getByRole('combobox')).toHaveValue('member')
  await capture(page, 'invite')
  await dialog.getByRole('button', { name: 'Отправить приглашение' }).click()
  await expect(page.getByText('Приглашение отправлено')).toBeVisible()
  const url = await mailLink(email, 'invite')
  const member = await browser.newPage({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: process.env.KONTUR_BROWSER !== 'firefox' && mobile,
    hasTouch: mobile,
  })
  try {
    await member.goto(url)
    await expect(member.getByRole('heading', { name: 'Приглашение в команду' })).toBeVisible()
    await expect.poll(() => new URL(member.url()).hash.length).toBe(0)
    await member.getByLabel('Имя и фамилия').fill(mobile ? 'Новый участник' : 'Алексей Смирнов')
    await member.getByLabel('Пароль', { exact: true }).fill(accountPassword)
    await member.getByLabel('Повторите пароль').fill(accountPassword)
    await member.getByRole('button', { name: 'Принять приглашение' }).click()
    await expect(member.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
    await expect(member).toHaveURL(origin + '/t/north/home')
    await member.goto('/t/south/home')
    await expect(member.getByRole('heading', { name: 'Организация недоступна' })).toBeVisible()
    await member.getByRole('link', { name: 'North' }).click()
    await expect(member.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
    await page.reload()
    await changeAccess(page, email, false)
    await member.reload()
    await expect(member.getByRole('heading', { name: 'Нет доступных организаций' })).toBeVisible()
    await expect(member.getByText(email)).toHaveCount(0)
    await changeAccess(page, email, true)
    await member.reload()
    await expect(member.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
    await signOut(member)
    await signIn(member, email, accountPassword)
    await signOut(member)
  } finally {
    await member.close()
  }
  await signOut(page)
})

test('B1-02: смена пароля по почте завершает действующий сеанс и закрывает ссылку', async ({
  page,
  browser,
}) => {
  const email = test.info().project.name === 'mobile' ? 'elena@north.test' : 'ivan@north.test'
  const next = randomBytes(24).toString('base64url')
  await signIn(page, email, password)
  const second = await browser.newContext({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: process.env.KONTUR_BROWSER !== 'firefox' && test.info().project.name === 'mobile',
    hasTouch: test.info().project.name === 'mobile',
  })
  try {
    const recovery = await second.newPage()
    await recovery.goto('/login')
    await recovery.getByRole('link', { name: 'Забыли пароль?' }).click()
    await expect(recovery.getByRole('heading', { name: 'Восстановление пароля' })).toBeVisible()
    await recovery.getByLabel('Рабочая почта').fill(email)
    const [submission] = await Promise.all([
      recovery.waitForResponse(
        (r) => r.url() === origin + '/api/v1/auth/reset-requests' && r.request().method() === 'POST',
      ),
      recovery.getByRole('button', { name: 'Отправить ссылку' }).click(),
    ])
    expect(submission.status()).toBe(202)
    await expect(recovery.getByRole('heading', { name: 'Проверьте почту' })).toBeVisible()
    const url = await mailLink(email, 'reset')
    const reset = async (target: Page, expected: 204 | 410) => {
      await target.goto(url, { waitUntil: 'domcontentloaded' })
      await expect(target.getByRole('heading', { name: 'Новый пароль' })).toBeVisible()
      await expect.poll(() => new URL(target.url()).hash.length).toBe(0)
      await target.getByLabel('Пароль', { exact: true }).fill(next)
      await target.getByLabel('Повторите пароль').fill(next)
      const [result] = await Promise.all([
        target.waitForResponse(
          (r) => r.url() === origin + '/api/v1/auth/reset' && r.request().method() === 'POST',
        ),
        target.getByRole('button', { name: 'Сохранить пароль' }).click(),
      ])
      expect(result.status()).toBe(expected)
    }
    await reset(recovery, 204)
    await expect(recovery.getByRole('heading', { name: 'Пароль изменён' })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Вход в рабочее пространство' })).toBeVisible()
    // Both same-tab fragment navigation and a fresh tab must reject the consumed token.
    await reset(recovery, 410)
    await expect(recovery.getByRole('heading', { name: 'Ссылка недействительна' })).toBeVisible()
    const duplicate = await second.newPage()
    await reset(duplicate, 410)
    await expect(duplicate.getByRole('heading', { name: 'Ссылка недействительна' })).toBeVisible()
    await signIn(page, email, next)
    await signOut(page)
  } finally {
    await second.close()
  }
})

test('B1-02: отложенное событие уже скрытой ссылки не сбрасывает ввод на новой форме', async ({ page }) => {
  const path = '/reset#token=first-test-link'
  await page.goto(path, { waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('heading', { name: 'Новый пароль' })).toBeVisible()
  await expect.poll(() => new URL(page.url()).hash).toBe('')
  const password = page.getByLabel('Пароль', { exact: true })
  await password.fill('first-draft')
  await page.goto('/reset#token=second-test-link')
  await expect(password).toHaveValue('')
  await expect.poll(() => new URL(page.url()).hash).toBe('')
  await password.fill('second-draft')
  // Replay the earlier notification after the browser has already replaced the URL.
  await page.evaluate((path) => {
    window.dispatchEvent(new HashChangeEvent('hashchange', { newURL: new URL(path, location.origin).href }))
  }, path)
  await page.getByLabel('Повторите пароль').fill('second-draft')
  await expect(password).toHaveValue('second-draft')
  await expect(page).toHaveURL(origin + '/reset')
})
