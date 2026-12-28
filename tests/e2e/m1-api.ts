import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@playwright/test'
import type { Me } from '../../packages/contracts/src/types.js'

export const origin = process.env.KONTUR_E2E_ORIGIN ?? ''
const password = process.env.KONTUR_E2E_PASSWORD ?? ''

export async function signIn(page: Page, email = 'anna@north.test', tenantSlug = 'north') {
  const local =
    process.env.KONTUR_PACKAGED === 'yes' && process.env.KONTUR_STORY
      ? /^https:\/\/127\.0\.0\.1:\d+$/
      : /^http:\/\/127\.0\.0\.1:\d+$/
  if (!local.test(origin) || !password) throw new Error('Use pnpm test:e2e --milestone M1')
  // WebKit can delay DOMContentLoaded while resolving the module graph.
  // Wait for the actual login form after the HTTP response is committed.
  const navigation = await page.goto('/login', { waitUntil: 'commit', timeout: 25000 })
  expect(navigation?.ok()).toBe(true)
  const address = page.getByLabel('Рабочая почта', { exact: true })
  await expect(address).toBeEditable({ timeout: 20000 })
  await address.fill(email)
  await page.getByLabel('Пароль', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
  const response = await page.request.get('/api/v1/me')
  expect(response.status()).toBe(200)
  const me = (await response.json()) as Me
  const tenant = me.tenants.find((tenant) => tenant.slug === tenantSlug)!
  const root = '/api/v1/tenants/' + tenant.id
  async function call<T>(path: string, method = 'GET', data?: unknown, version?: number): Promise<T> {
    const response = await page.request.fetch(root + path, {
      method,
      data,
      headers: {
        Origin: origin,
        'X-CSRF-Token': me.csrf_token,
        'Idempotency-Key': randomUUID(),
        ...(version !== undefined ? { 'If-Match': '"' + version + '"' } : {}),
      },
    })
    expect(response.ok(), method + ' ' + path + ' · ' + response.status()).toBeTruthy()
    return (response.status() === 204 ? undefined : await response.json()) as T
  }
  return { call, me, root }
}
