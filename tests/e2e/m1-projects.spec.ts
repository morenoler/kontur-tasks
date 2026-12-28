import { expect, test, type Page } from '@playwright/test'

const origin = process.env.KONTUR_E2E_ORIGIN ?? ''
const password = process.env.KONTUR_E2E_PASSWORD ?? ''
const anna = 'anna@north.test'
const owner = 'owner@north.test'

test.beforeAll(() => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !password) {
    throw new Error('Для браузерных проверок нужен локальный сервер с отдельной тестовой базой.')
  }
})

function mobile() {
  return test.info().project.name === 'mobile'
}

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    const dialog = document.querySelector('dialog[open]')
    return Math.max(root.scrollWidth - root.clientWidth, dialog ? dialog.scrollWidth - dialog.clientWidth : 0)
  })
  expect(overflow, 'Страница и диалог должны помещаться по ширине экрана').toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    fullPage: true,
    animations: 'disabled',
  })
}

async function signIn(page: Page, email: string) {
  await page.goto('/login')
  await page.getByLabel('Рабочая почта', { exact: true }).fill(email)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).press('Enter')
  await expect(page).toHaveURL(origin + '/t/north/home')
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
}

async function allProjects(page: Page) {
  if (mobile()) await page.getByRole('button', { name: 'Открыть меню' }).press('Enter')
  await page.getByRole('navigation').getByRole('link', { name: 'Все проекты', exact: true }).press('Enter')
  await expect(page).toHaveURL(origin + '/t/north/projects')
  await expect(page.getByRole('heading', { name: 'Все проекты' })).toBeVisible()
}

async function projectForm(page: Page, name: string) {
  // Both the page header and the empty state offer creation.
  const trigger = page.getByRole('main').getByRole('button', { name: 'Создать проект', exact: true }).first()
  await trigger.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Создать проект' })
  const title = dialog.getByRole('textbox', { name: /^Название проекта/ })
  const key = dialog.getByRole('textbox', { name: /^Ключ проекта/ })
  const submit = dialog.getByRole('button', { name: 'Создать проект' })
  await expect(title).toBeFocused()
  await title.fill(name)
  await title.press('Tab')
  await expect(key).toBeFocused()
  return { dialog, title, key, trigger, submit }
}

async function submitProject(page: Page, status: 201 | 409) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/projects')),
    page.getByRole('dialog').getByRole('button', { name: 'Создать проект' }).press('Enter'),
  ])
  expect(response.status()).toBe(status)
}

function summary(key: string) {
  return origin + '/t/north/p/' + key + '/summary'
}

async function projectReady(page: Page, key: string, name: string) {
  await expect(page).toHaveURL(summary(key))
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Рабочий процесс' })).toBeVisible()
}

test('B2-01 B2-03 B2-05: создание проекта с клавиатуры, прямая ссылка, поиск и занятый ключ', async ({
  page,
}) => {
  const key = mobile() ? 'WEBM' : 'WEBD'
  const name = 'Запуск витрины ' + key
  await signIn(page, anna)
  await allProjects(page)
  const form = await projectForm(page, name)
  await form.key.fill('1-')
  await form.submit.press('Enter')
  await expect(form.key).toBeFocused()
  await expect(form.key).toHaveAttribute('aria-invalid', 'true')
  await expect(form.dialog.getByRole('alert')).toContainText('Начните с латинской буквы')
  await form.key.fill(key.toLowerCase())
  await expect(form.key).toHaveValue(key)
  await expect(form.dialog.getByText('Ключ первой задачи · ' + key + '-1')).toBeVisible()
  await form.key.press('Tab')
  const software = form.dialog.getByRole('radio', { name: /Разработка ПО/ })
  await expect(software).toBeFocused()
  await software.press('ArrowRight')
  await expect(form.dialog.getByRole('radio', { name: /Бизнес-проект/ })).toBeChecked()
  await capture(page, 'create-project')
  await submitProject(page, 201)
  await projectReady(page, key, name)
  const main = page.getByRole('main')
  await expect(main.getByText('Бизнес-проект', { exact: true })).toBeVisible()
  await expect(main.getByText('Администратор проекта', { exact: true })).toBeVisible()
  for (const stage of ['Открыта', 'В работе', 'Проверка', 'Готова']) {
    await expect(main.getByText(stage, { exact: true })).toBeVisible()
  }
  await main.getByRole('button', { name: 'Добавить в избранное' }).press('Enter')
  await expect(main.getByRole('button', { name: 'Убрать из избранного' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const direct = await page.context().newPage()
  try {
    await direct.goto(summary(key))
    await direct.reload()
    await projectReady(direct, key, name)
    await expect(direct.getByRole('main').getByRole('button', { name: 'Убрать из избранного' })).toBeVisible()
    await capture(direct, 'project-summary')
  } finally {
    await direct.close()
  }
  await allProjects(page)
  const search = main.getByRole('searchbox', { name: 'Название или ключ проекта' })
  await search.fill('никаких-совпадений')
  await expect(main.getByText('Проектов не найдено')).toBeVisible()
  await search.fill(key.toLowerCase())
  const project = main.getByRole('article').filter({ hasText: name })
  await expect(project).toHaveCount(1)
  await expect(project.getByRole('button', { name: 'Убрать из избранного' })).toBeVisible()
  const draft = 'Другой проект'
  const duplicate = await projectForm(page, draft)
  await duplicate.key.fill(key.toLowerCase())
  await submitProject(page, 409)
  await expect(duplicate.dialog.getByRole('alert')).toContainText('Этот ключ уже занят')
  await expect(duplicate.title).toHaveValue(draft)
  await expect(duplicate.key).toHaveValue(key)
  await capture(page, 'duplicate-key')
  await page.keyboard.press('Escape')
  await expect(duplicate.dialog).toHaveCount(0)
  await expect(duplicate.trigger).toBeFocused()
  await expect(search).toHaveValue(key.toLowerCase())
  await project.getByRole('link', { name, exact: true }).press('Enter')
  await projectReady(page, key, name)
})

async function denied(page: Page, key: string, name: string) {
  await page.goto(summary(key))
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Страница не найдена или доступ к ней закрыт',
  )
  await expect(page.getByText(name, { exact: true })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'Настройки проекта' })).toHaveCount(0)
}

async function preview(page: Page, from: string, to: string) {
  const dialog = page.getByRole('dialog', { name: 'Управлять доступом' })
  await dialog.getByRole('button', { name: 'Проверить изменения' }).click()
  await expect(dialog.getByRole('heading', { name: 'Права доступа изменятся · 1' })).toBeVisible()
  await expect(dialog.getByText('Владелец', { exact: true }).first()).toBeVisible()
  for (const role of [from, to]) await expect(dialog.getByText(role, { exact: true })).toBeVisible()
}

async function confirmAccess(page: Page, count: number) {
  const dialog = page.getByRole('dialog', { name: 'Управлять доступом' })
  const [result] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/members')),
    dialog.getByRole('button', { name: 'Подтвердить изменения' }).click(),
  ])
  expect(result.status()).toBe(200)
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Команда проекта ' + count })).toBeVisible()
}

test('B1-03 B2-05: добавление, смена роли и отзыв доступа через настройки в двух сеансах', async ({
  page,
  browser,
}) => {
  const key = mobile() ? 'TEAMM' : 'TEAMD'
  const name = 'Планирование ' + key
  await signIn(page, anna)
  await allProjects(page)
  const form = await projectForm(page, name)
  await form.key.fill(key)
  await submitProject(page, 201)
  await projectReady(page, key, name)
  await page.getByRole('link', { name: 'Настройки проекта' }).click()
  const settings = origin + '/t/north/p/' + key + '/settings'
  await expect(page).toHaveURL(settings)
  const manage = page.getByRole('button', { name: 'Управлять доступом' })
  const dialog = page.getByRole('dialog', { name: 'Управлять доступом' })
  const role = dialog.getByRole('combobox', { name: 'Проектная роль · Владелец' })
  const second = await browser.newPage({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: process.env.KONTUR_BROWSER !== 'firefox' && mobile(),
    hasTouch: mobile(),
  })
  try {
    // The tenant owner has no project permissions until Anna explicitly grants them.
    await signIn(second, owner)
    await denied(second, key, name)
    await manage.click()
    await expect(dialog.getByRole('button', { name: 'Проверить изменения' })).toBeDisabled()
    const people = dialog.getByRole('searchbox', { name: 'Имя или адрес почты' })
    const candidate = dialog.getByRole('button').filter({ hasText: owner })
    await expect(candidate).toBeVisible()
    await people.fill('pavel@south.test')
    // A person from the previous query must not remain actionable during debounce.
    expect(await candidate.count()).toBe(0)
    await expect(dialog.getByText('Нет подходящих участников')).toBeVisible()
    await people.fill(owner)
    await dialog.getByRole('button').filter({ hasText: owner }).click()
    await expect(role).toHaveValue('member')
    await role.selectOption({ label: 'Администратор проекта' })
    await capture(page, 'add-administrator')
    await preview(page, 'Нет доступа', 'Администратор проекта')
    await denied(second, key, name)
    await confirmAccess(page, 2)
    await second.goto(settings)
    await expect(second.getByRole('button', { name: 'Управлять доступом' })).toBeVisible()
    await manage.click()
    await expect(role).toHaveValue('project_admin')
    await role.selectOption({ label: 'Наблюдатель' })
    await preview(page, 'Администратор проекта', 'Наблюдатель')
    await dialog.getByRole('button', { name: 'Назад' }).click()
    await expect(role).toHaveValue('viewer')
    await preview(page, 'Администратор проекта', 'Наблюдатель')
    await confirmAccess(page, 2)
    await second.goto(settings)
    await expect(second.getByRole('main').getByRole('alert')).toContainText(
      'Для этого действия не хватает прав',
    )
    await expect(second.getByRole('button', { name: 'Управлять доступом' })).toHaveCount(0)
    await second.goto(summary(key))
    await projectReady(second, key, name)
    await expect(second.getByRole('link', { name: 'Настройки проекта' })).toHaveCount(0)
    await expect(second.getByRole('main').getByText('Наблюдатель', { exact: true })).toBeVisible()
    await capture(second, 'viewer')
    await manage.click()
    await expect(role).toHaveValue('viewer')
    await dialog.getByRole('button', { name: 'Убрать из проекта · Владелец' }).click()
    await preview(page, 'Наблюдатель', 'Нет доступа')
    await expect(dialog.getByText(/потеряют доступ к проекту и его задачам/)).toBeVisible()
    await capture(page, 'remove-member')
    await confirmAccess(page, 1)
    await expect(page.getByRole('main').getByText('Владелец', { exact: true })).toHaveCount(0)
    await denied(second, key, name)
    await allProjects(second)
    await expect(second.getByText(name, { exact: true })).toHaveCount(0)
  } finally {
    await second.close()
  }
})
