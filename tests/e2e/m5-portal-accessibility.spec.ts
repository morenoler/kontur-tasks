import { test, expect } from '@playwright/test'
import type { Member } from '../../packages/contracts/src/types.js'
import { checkPage } from './accessibility.js'
import { origin } from './m1-api.js'
import { desk, btn, openCustomer } from './m5-service-helpers.js'

test('Q1-08 B2-05 S1-01 S1-03 S1-05: доступность портала клиента, формы обращения и очередей', async ({
  page,
  browser,
}, info) => {
  test.setTimeout(155000)
  const f = await desk(page, 'YAC')
  const portal = await f.createPortal()
  const members = await f.call<{ data: Member[] }>('/members?limit=100')
  const user = members.data.find((person) => person.email === 'customer@north.test')!
  await f.call('/service/portals/' + portal.id + '/profiles', 'POST', { user_id: user.user_id })
  const viewport = info.project.name === 'mobile' ? { width: 360, height: 800 } : { width: 720, height: 450 }
  await page.setViewportSize(viewport)
  await page.goto(f.path + '/queues')
  const create = btn(page, 'Создать очередь')
  await expect(create).toBeVisible()
  await checkPage(page)
  await create.press('Enter')
  const form = page.getByRole('dialog')
  await expect(form.getByLabel('Название очереди')).toBeVisible()
  await checkPage(page)
  await page.keyboard.press('Escape')
  await expect(form).toHaveCount(0)
  await expect(create).toBeFocused()
  const customer = await browser.newContext({ baseURL: origin, viewport, locale: 'ru-RU' })
  try {
    const reader = await customer.newPage()
    const verify = await openCustomer(reader)
    const link = reader.getByRole('link', { name: portal.name, exact: true })
    await expect(link).toBeVisible()
    await checkPage(reader)
    await link.press('Enter')
    const service = reader.getByRole('link', { name: portal.services[0]!.name, exact: true })
    await expect(service).toBeVisible()
    await checkPage(reader)
    await service.press('Enter')
    const fields = reader.locator('.custom-fields .control')
    await fields.first().fill('Пропадает связь со складом')
    await fields.last().fill('Ошибка при отправке остатков в конце дня')
    await checkPage(reader)
    await btn(reader, 'Проверить обращение').press('Enter')
    await expect(btn(reader, 'Отправить обращение')).toBeVisible()
    await checkPage(reader)
    verify()
  } finally {
    await customer.close()
  }
})
