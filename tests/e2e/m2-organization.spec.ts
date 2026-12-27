import { expect, test } from '@playwright/test'
import type { Me } from '../../packages/contracts/src/types.js'
import type { OrganizationPolicy } from '../../packages/contracts/src/policy.js'
import { origin, signIn } from './m1-api.js'

test('B1-04 B2-01 права организации меняют доступ к созданию проекта в открытой сессии', async ({
  page,
  browser,
}) => {
  const { call, root } = await signIn(page)
  const initial = await call<OrganizationPolicy>('/organization/grants')
  const key = test.info().project.name === 'mobile' ? 'ORGM' : 'ORGD'
  const member = await browser.newPage({ baseURL: origin, locale: 'ru-RU', viewport: page.viewportSize() })
  try {
    await signIn(member, 'ivan@north.test')
    await member.goto('/t/north/projects')
    const list = member.locator('.projects-page')
    const create = list.getByRole('button', { name: 'Создать проект' })
    await expect(list.getByRole('heading', { name: 'Все проекты' })).toBeVisible()
    await expect(create).toHaveCount(0)
    await page.goto('/t/north/admin/groups')
    const setup = page.getByRole('region', { name: 'Права организации' })
    const edit = setup.getByRole('button', { name: 'Настроить права организации' })
    await edit.click()
    const panel = page.getByRole('dialog', { name: 'Настроить права организации' })
    await panel.getByLabel('Для кого действует правило').selectOption({ label: 'Иван' })
    await panel.getByRole('button', { name: 'Добавить правило' }).click()
    const publish = async () => {
      await panel.getByRole('button', { name: 'Проверить изменения' }).click()
      await expect(panel).toContainText('Изменений в правах · 1')
      await panel.getByRole('button', { name: 'Опубликовать' }).click()
      await expect(panel).toHaveCount(0)
    }
    await publish()
    await expect(create).toBeVisible({ timeout: 15000 })
    await create.click()
    const form = member.getByRole('dialog', { name: 'Создать проект' })
    await form.getByLabel('Название проекта').fill('Локальная команда ' + key)
    await form.locator('input[name="key"]').fill(key)
    // The new project grants its creator project_admin. Wait until the
    // other session has reloaded its ACL before opening the second editor.
    const revision = (me: Me) => me.tenants.find((t) => root.endsWith('/' + t.id))!.access_revision
    const before = revision(await (await page.request.get('/api/v1/me')).json())
    const refreshed = page.waitForResponse(
      async (response) => {
        if (new URL(response.url()).pathname !== '/api/v1/me' || !response.ok()) return false
        return revision(await response.json()) > before
      },
      { timeout: 15000 },
    )
    await Promise.all([refreshed, form.getByRole('button', { name: 'Создать проект' }).click()])
    await expect(member.getByRole('heading', { name: 'Локальная команда ' + key })).toBeVisible()
    await member.goto('/t/north/projects')
    await expect(create).toBeVisible()
    await expect(setup).toContainText('Версия ' + (initial.version + 1))
    await edit.click()
    await panel.getByRole('button', { name: /Убрать.*Иван.*Создавать локальные проекты/ }).click()
    await publish()
    await expect(create).toHaveCount(0, { timeout: 15000 })
    await expect(list.getByRole('link', { name: 'Локальная команда ' + key })).toBeVisible()
    expect((await call<OrganizationPolicy>('/organization/grants')).grants).toEqual(initial.grants)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(1)
  } finally {
    await member.close()
    // A failing browser assertion must not grant project.create to the next test.
    const current = await call<OrganizationPolicy>('/organization/grants')
    if (JSON.stringify(current.grants) !== JSON.stringify(initial.grants))
      await call('/organization/grants', 'PUT', { grants: initial.grants }, current.version)
  }
})
