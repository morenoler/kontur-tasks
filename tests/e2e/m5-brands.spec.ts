import { test, expect } from '@playwright/test'
import type { CustomerProfile, PortalRequests, ServicePortal } from '../../packages/contracts/src/service.js'
import type { Member } from '../../packages/contracts/src/types.js'
import { desk, btn, capture, openCustomer } from './m5-service-helpers.js'
import { origin, signIn } from './m1-api.js'

test('AC-S3-03: два бренда в одном проекте, общая учётная запись, отдельная история и служебные заметки', async ({
  page,
  browser,
}) => {
  test.setTimeout(150000)
  const f = await desk(page, 'BRD')
  const user = (await f.call<{ data: Member[] }>('/members?limit=100')).data.find(
    (row) => row.email === 'customer@north.test',
  )!
  const brands: ServicePortal[] = [],
    profiles: CustomerProfile[] = []
  for (const suffix of ['a', 'b']) {
    const brand = await f.call<ServicePortal>('/service/brands', 'POST', {
      ...f.portalInput,
      name: 'Бренд ' + suffix,
      slug: f.slug + '-' + suffix,
    })
    brands.push(brand)
    const saved = await f.call<CustomerProfile>('/service/portals/' + brand.id + '/profiles', 'POST', {
      user_id: user.user_id,
    })
    const profile = await f.call<CustomerProfile>(
      '/service/profiles/' + saved.id,
      'PATCH',
      { notes: 'Внутренний код ' + suffix, terms: 'Условия ' + suffix },
      saved.version,
    )
    profiles.push(profile)
  }
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await reader.bringToFront()
    const check = await openCustomer(reader)
    const tickets: string[] = []
    for (const brand of brands) {
      const portal = '/t/north/portal/' + brand.slug
      await reader.goto(portal + '/new/' + brand.services[0]!.id)
      await reader.getByRole('textbox', { name: 'Тема', exact: true }).fill('Обращение · ' + brand.name)
      await reader.getByRole('textbox', { name: 'Описание', exact: true }).fill('Нужна консультация')
      await btn(reader, 'Проверить обращение').press('Enter')
      await btn(reader, 'Отправить обращение').press('Enter')
      await expect(reader).toHaveURL(/\/requests\/[0-9a-f-]+$/)
      tickets.push(reader.url().split('/').at(-1)!)
    }
    for (const [index, brand] of brands.entries()) {
      const portal = '/portal/' + brand.slug + '/requests'
      const response = reader.waitForResponse(
        (r) => r.request().method() === 'GET' && new URL(r.url()).pathname === f.root + portal,
      )
      await reader.goto('/t/north' + portal)
      const visible = (await (await response).json()) as PortalRequests
      expect(visible.data.map((row) => row.id)).toEqual([tickets[index]])
      await expect(reader.getByText('Обращение · ' + brand.name, { exact: true })).toBeVisible()
      await expect(reader.getByText('Обращение · ' + brands[1 - index]!.name, { exact: true })).toHaveCount(0)
      const hidden = await reader.request.get(f.root + portal + '/' + tickets[1 - index])
      expect(hidden.status()).toBe(404)
      expect(JSON.stringify(visible)).not.toContain('Внутренний код')
      const own = await reader.request.get(f.root + portal + '/' + tickets[index])
      expect(await own.text()).not.toContain('Внутренний код')
      const current = await f.call<CustomerProfile>('/service/profiles/' + profiles[index]!.id)
      expect(current.requests?.map((row) => row.id)).toEqual([tickets[index]])
    }
    check()
    await reader.close()
    await page.bringToFront()
    await page.goto(f.path + '/service')
    const choose = page.getByLabel('Выбранный портал')
    await choose.selectOption(brands[0]!.id)
    await expect(choose).toHaveValue(brands[0]!.id)
    await btn(page, 'Клиенты').press('Enter')
    await btn(page, 'Открыть профиль').press('Enter')
    const profile = page.getByRole('dialog', { name: 'Профиль клиента' })
    await expect(profile.getByLabel('Внутренние заметки')).toHaveValue('Внутренний код a')
    await expect(profile).not.toContainText('Обращение · Бренд b')
    await capture(page, 'brand-profile')
    await btn(profile, 'Отмена').press('Enter')
    await expect(profile).toHaveCount(0)
    const secondList = page.waitForResponse((r) =>
      r.url().includes('/service/portals/' + brands[1]!.id + '/profiles?'),
    )
    await choose.selectOption(brands[1]!.id)
    await expect(choose).toHaveValue(brands[1]!.id)
    expect((await secondList).status()).toBe(200)
    await btn(page, 'Открыть профиль').press('Enter')
    await expect(profile.getByLabel('Внутренние заметки')).toHaveValue('Внутренний код b')
  } finally {
    if (!reader.isClosed()) await reader.close()
  }
})

test('S3-05: проверка маршрута, запись заметки без чтения и явное персональное исключение', async ({
  page,
  browser,
}) => {
  test.setTimeout(140000)
  const f = await desk(page, 'ACL')
  const members = (await f.call<{ data: Member[] }>('/members?limit=100')).data
  const ivan = members.find((person) => person.email === 'ivan@north.test')!.user_id
  const customer = members.find((person) => person.email === 'customer@north.test')!.user_id
  await f.call(
    '/projects/' + f.project.id + '/members',
    'PUT',
    {
      members: [
        { user_id: f.me.user.id, role: 'project_admin' },
        { user_id: ivan, role: 'agent' },
      ],
    },
    f.project.version,
  )
  const portal = await f.call<ServicePortal>('/service/brands', 'POST', {
    ...f.portalInput,
    routes: [{ service_name: 'Экспресс', project_id: f.project.id }],
  })
  const created = await f.call<CustomerProfile>('/service/portals/' + portal.id + '/profiles', 'POST', {
    user_id: customer,
  })
  await f.call('/service/profiles/' + created.id, 'PATCH', { notes: 'Скрыто от агента' }, created.version)
  await page.goto('/t/north/service/' + f.key + '/settings')
  const route = page.getByRole('region', { name: 'Проверка маршрута' })
  await route.getByLabel('Название услуги').fill('Экспресс')
  await btn(route, 'Проверить маршрут').press('Enter')
  await expect(route).toContainText('Совпадение по услуге')
  await route.getByLabel('Название услуги').fill('Иное')
  await btn(route, 'Проверить маршрут').press('Enter')
  await expect(route).toContainText('Резервная очередь')
  await btn(page, 'Права на поля').press('Enter')
  const policy = page.getByRole('region', { name: 'Права по ролям' })
  const note = policy.getByRole('group', { name: 'Специалист · Внутренние заметки' })
  await note.getByRole('checkbox', { name: 'Изменение' }).check()
  await expect(note.getByRole('checkbox', { name: 'Просмотр' })).not.toBeChecked()
  const saved = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/profile-roles'),
  )
  await btn(policy, 'Сохранить').press('Enter')
  expect((await saved).status()).toBe(200)
  await capture(page, 'brand-permissions')
  const peer = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await peer.bringToFront()
    const agent = await signIn(peer, 'ivan@north.test')
    const read = () => agent.call<CustomerProfile>('/service/profiles/' + created.id)
    expect((await read()).notes).toBeUndefined()
    await peer.goto(f.path + '/service')
    await btn(peer, 'Клиенты').press('Enter')
    await btn(peer, 'Открыть профиль').press('Enter')
    const form = peer.getByRole('dialog', { name: 'Профиль клиента' })
    await form.getByRole('checkbox', { name: 'Заменить скрытое значение · Внутренние заметки' }).check()
    await expect(form.getByLabel('Внутренние заметки', { exact: true })).toHaveValue('')
    await form.getByLabel('Внутренние заметки', { exact: true }).fill('Заменено агентом')
    await btn(form, 'Сохранить').press('Enter')
    await expect(form).toHaveCount(0)
    expect((await read()).notes).toBeUndefined()
    expect((await f.call<CustomerProfile>('/service/profiles/' + created.id)).notes).toBe('Заменено агентом')
    await page.bringToFront()
    const custom = page.getByRole('region', { name: 'Персональные исключения' })
    const exception = custom.getByRole('group', { name: 'Внутренние заметки' })
    await exception.getByRole('checkbox', { name: 'Назначить отдельно' }).check()
    await exception.getByRole('checkbox', { name: 'Изменение' }).uncheck()
    const overwritten = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/grants'),
    )
    await btn(custom, 'Сохранить').press('Enter')
    expect((await overwritten).ok()).toBeTruthy()
    expect((await read()).writable).not.toContain('notes')
  } finally {
    await peer.close()
  }
})
