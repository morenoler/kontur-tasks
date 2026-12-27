import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { FormInfo, FormPolicy } from '../../packages/contracts/src/forms.js'
import { signIn } from './m1-api.js'
const button = (where: Page | Locator, name: string) => where.getByRole('button', { name, exact: true })
const mobile = () => test.info().project.name === 'mobile'
async function setup(page: Page, code: string) {
  const session = await signIn(page)
  const key = code + (mobile() ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Заявки ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const root = '/projects/' + p.id
  const details = await session.call<ProjectDetail>(root)
  const type_id = details.types.find((t) => t.level === 0)!.id
  const view = '/t/north/p/' + key + '/settings'
  const section = page.getByRole('region', { name: 'Формы проекта' })
  const dialog = page.getByRole('dialog')
  const tenant = session.me.tenants.find((t) => t.slug === 'north')!.id
  return { ...session, root, tenant, section, dialog, view, p, details, type_id }
}
const choice = { key: 'subject', target: 'summary', required: true, label: 'Что случилось?' }
test('W3-03 AC-W3-03: публикация по ссылке, анонимная отправка, повтор после потери ответа и отзыв', async ({
  page,
  browser,
}) => {
  const { call, view, section, dialog } = await setup(page, 'FRM')
  const policy = await call<FormPolicy>('/settings/public-forms')
  if (policy.enabled) await call('/settings/public-forms', 'PATCH', { enabled: false }, policy.version)
  await page.goto(view)
  await button(section, 'Разрешить публичные формы').click({ timeout: 5000 })
  await button(dialog, 'Разрешить').click()
  await expect(dialog).toHaveCount(0)
  await button(section, 'Создать форму').click()
  await dialog.getByLabel('Название формы').fill('Связаться с поддержкой')
  await dialog.getByLabel('Кто может отправлять').selectOption('PUBLIC')
  await dialog.getByLabel('Подпись вопроса 1').fill('Что случилось?')
  await button(dialog, 'Сохранить черновик').click()
  const row = section.getByRole('listitem').filter({ hasText: 'Связаться с поддержкой' })
  await button(row, 'Опубликовать').click()
  await button(dialog, 'Опубликовать').click()
  await expect(dialog).toHaveCount(0)
  await button(row, 'Ссылка').click()
  const url = await dialog.getByLabel('Ссылка на форму').inputValue()
  expect(url).toContain('#token=')
  await button(dialog, 'Готово').click()
  const guest = await browser.newPage({ viewport: page.viewportSize() })
  try {
    const urls: string[] = []
    guest.on('request', (r) => urls.push(r.url()))
    await guest.goto(url)
    await expect(guest.getByRole('heading', { name: 'Связаться с поддержкой' })).toBeVisible()
    expect(guest.url()).not.toContain('token=')
    const field = guest.getByLabel('Что случилось?')
    await button(guest, 'Отправить заявку').click()
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await field.fill('Не вижу историю заказов')
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await guest.screenshot({ path: test.info().outputPath('form.png') })
    let first = ''
    await guest.route(
      '**/submissions',
      async (route) => {
        const response = await route.fetch()
        first = (await response.json()).receipt
        await route.abort('failed')
      },
      { times: 1 },
    )
    await button(guest, 'Отправить заявку').click()
    await expect(guest.getByRole('alert')).toBeVisible()
    await expect(field).toHaveValue('Не вижу историю заказов')
    await button(guest, 'Отправить заявку').click()
    await expect(guest.getByRole('heading', { name: 'Заявка принята' })).toBeVisible()
    expect(first).toBeTruthy()
    await expect(guest.getByText(first, { exact: true })).toBeVisible()
    expect(urls.some((u) => u.split('#')[0]!.includes(url.split('#token=')[1]!))).toBe(false)
    await button(row, 'Закрыть форму').click()
    await button(dialog, 'Отозвать ссылку').click()
    await expect(row).toContainText('Черновик')
    await guest.goto(url)
    await expect(guest.getByRole('heading', { name: 'Форма недоступна' })).toBeVisible()
  } finally {
    await guest.close()
  }
})

test('W3-03: условие по предыдущему ответу, изменение порядка и изоляция опубликованной редакции', async ({
  page,
}) => {
  const { call, p, root, section, view, dialog, tenant, type_id } = await setup(page, 'ASK')
  const draft = await call<FormInfo>('/forms', 'POST', {
    title: 'Заказ оборудования',
    mode: 'MEMBERS',
    project_id: p.id,
    type_id,
    questions: [
      choice,
      {
        key: 'note',
        target: 'description',
        label: 'Модель',
        required: true,
        when: { key: 'subject', equals: 'Ноутбук' },
      },
    ],
  })
  await call('/forms/' + draft.id + '/publish', 'POST', {}, draft.version)
  await page.goto(view)
  const row = section.getByRole('listitem').filter({ hasText: 'Заказ оборудования' })
  await button(row, 'Изменить форму').click({ timeout: 5000 })
  await dialog.getByLabel('Подпись вопроса 2').fill('Название модели')
  await button(dialog, 'Добавить вопрос').click()
  await dialog.getByLabel('Поле задачи 3').selectOption('due_date')
  await dialog.getByLabel('Подпись вопроса 3').fill('Когда нужно получить?')
  await button(dialog, 'Поднять вопрос 3').click()
  await expect(dialog.getByLabel('Подпись вопроса 2')).toHaveValue('Когда нужно получить?')
  await button(dialog, 'Сохранить черновик').click()
  await expect(row).toContainText('Есть изменения')
  const publicView = '/forms/' + tenant + '/' + draft.id
  await page.goto(publicView)
  await page.getByLabel('Что случилось?').fill('Ноутбук')
  await expect(page.getByLabel('Модель')).toBeVisible()
  await expect(page.getByLabel('Когда нужно получить?')).toHaveCount(0)
  const list = await call<{ data: FormInfo[] }>(root + '/forms')
  const current = list.data[0]!
  await call('/forms/' + current.id + '/publish', 'POST', {}, current.version)
  await page.getByLabel('Модель').fill('Серия К')
  await button(page, 'Отправить заявку').click()
  await expect(page.getByRole('alert')).toContainText('Форма изменилась')
  await expect(page.getByLabel('Модель')).toHaveValue('Серия К')
  await button(page, 'Обновить форму').click()
  await expect(page.getByLabel('Когда нужно получить?')).toBeVisible()
  await page.getByLabel('Что случилось?').fill('Ноутбук')
  await page.getByLabel('Название модели').fill('Серия К')
  await page.getByLabel('Что случилось?').fill('Другое')
  await expect(page.getByLabel('Название модели')).toHaveCount(0)
  await button(page, 'Отправить заявку').click()
  await expect(page.getByRole('heading', { name: 'Заявка принята' })).toBeVisible()
})
