import { expect, test, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { DiscoveryConfig } from '../../packages/contracts/src/discovery.js'
import type { Idea } from '../../packages/contracts/src/ideas.js'
import { signIn } from './m1-api.js'
import { btn } from './m3-analytics-helpers.js'

export const field = (root: Page | Locator, name: string) => root.getByLabel(name, { exact: true })
export const keyFor = (prefix: string) => prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
export function ideaBody(type_id: string, owner_id: string, title = 'Повторный заказ') {
  return {
    type_id,
    owner_id,
    title,
    problem: 'Повторный ввод адреса',
    hypothesis: 'Покажем недавние адреса',
    expected_effect: 'Быстрее оформить заказ',
    metric: 'Время оформления, секунд',
    target: 90,
    reach: 400,
    impact: 2,
    confidence_pct: 75,
    effort: 3,
    start_date: '2027-02-01',
    end_date: '2027-02-25',
  }
}

export async function product(page: Page, prefix: string) {
  const f = await signIn(page)
  const key = keyFor(prefix)
  const createProject = (code: string) =>
    f.call<ProjectDetail>('/projects', 'POST', {
      key: code,
      name: 'Витрина ' + code,
      kind: 'DISCOVERY',
      template: 'DISCOVERY',
    })
  const project = await createProject(key)
  const base = '/projects/' + project.id
  const config = await f.call<DiscoveryConfig>(base + '/discovery')
  const path = '/t/north/discovery/' + key
  const idea = (title: string, overrides: Partial<Idea> = {}) =>
    f.call<Idea>(base + '/ideas', 'POST', {
      ...ideaBody(config.types.at(0)!.id, f.me.user.id, title),
      ...overrides,
    })
  return { ...f, key, path, base, project, createProject, config, idea }
}

export async function action(page: Page, submit: Locator, method: string, suffix: string, status = 200) {
  await expect(submit).toBeEnabled()
  const [res] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === method && new URL(r.url()).pathname.endsWith(suffix),
      { timeout: 20000 },
    ),
    submit.click({ timeout: 15000 }),
  ])
  expect(res.status(), method + ' ' + suffix).toBe(status)
  return res
}

export async function stage(page: Page, dialog: Locator, id: string, value: string) {
  await field(dialog, 'Следующий этап').selectOption(value)
  await action(page, btn(dialog, 'Сменить этап'), 'PATCH', '/ideas/' + id)
  await expect(dialog.locator('.idea-stage')).toHaveClass(new RegExp('is-' + value))
}
