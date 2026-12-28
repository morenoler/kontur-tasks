import { test, expect, type Page } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { NewPortal, ServicePortal } from '../../packages/contracts/src/service.js'
import { signIn } from './m1-api.js'
export { btn, capture } from './m3-analytics-helpers.js'
export async function desk(page: Page, prefix: string) {
  const context = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await context.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Служба ' + key,
    kind: 'SERVICE',
    template: 'SERVICE',
  })
  const slug = key.toLowerCase(),
    portalPath = '/t/north/portal/' + slug
  const portalInput: NewPortal = {
    project_id: project.id,
    slug,
    name: 'Центр ' + key,
    locale: 'ru',
    theme: '#125cbc',
    enabled: true,
    channels: ['PORTAL', 'EMAIL', 'CHAT', 'WIDGET'],
    team_ids: [],
    routes: [],
    assistant: '',
  }
  return {
    ...context,
    key,
    project,
    slug,
    portalPath,
    portalInput,
    path: '/t/north/p/' + key,
    createPortal: () => context.call<ServicePortal>('/service/portals', 'POST', portalInput),
  }
}
export async function openCustomer(page: Page, email = 'customer@north.test') {
  await page.bringToFront()
  const accesses: string[] = []
  page.on('request', (req) => {
    const path = new URL(req.url()).pathname
    const tenantPath = path.match(/^\/api\/v1\/tenants\/[^/]+(\/.*)$/)?.[1]
    if (tenantPath && !tenantPath.startsWith('/portal/')) accesses.push(tenantPath)
  })
  const navigation = await page.goto('/login', { waitUntil: 'commit', timeout: 25000 })
  expect(navigation?.ok()).toBe(true)
  const address = page.getByLabel('Рабочая почта', { exact: true })
  await expect(address).toBeEditable({ timeout: 20000 })
  await address.fill(email)
  await page.getByLabel('Пароль', { exact: true }).fill(process.env.KONTUR_E2E_PASSWORD ?? '')
  await page.getByRole('button', { name: 'Войти', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Центр поддержки', exact: true })).toBeVisible()
  return () => expect(accesses, 'Клиенту доступны только API портала').toEqual([])
}
