import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'
export const btn = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
export async function setup(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Аналитика ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const create = (summary: string, extra: Record<string, unknown> = {}) =>
    call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      type_id: project.types.find((t) => t.level === 0)!.id,
      summary,
      ...extra,
    })
  return { call, me, key, project, create, root: '/t/north/p/' + key }
}
export async function capture(page: Page, name: string) {
  const fits = await page.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll('dialog[open], main, .page, .dashboard-grid'),
    ].every((e) => e.scrollWidth - e.clientWidth < 2),
  )
  expect(fits, 'У страницы нет горизонтальной прокрутки').toBe(true)
  await page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' })
}
