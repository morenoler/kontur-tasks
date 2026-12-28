import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { Release } from '../../packages/contracts/src/releases.js'
import { signIn } from './m1-api.js'
export const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
export async function setup(page: Page, prefix: string) {
  const session = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Поставка ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const project = '/projects/' + p.id
  const create = (summary: string) =>
    session.call<IssueDetail>(project + '/issues', 'POST', {
      summary,
      type_id: p.types.find((i) => i.level === 0)!.id,
    })
  const release = (name: string) => session.call<Release>(project + '/releases', 'POST', { name })
  const set = (issue: IssueDetail, fix_ids: string[], affects_ids: string[] = []) =>
    session.call<IssueDetail>(
      '/issues/' + issue.id + '/releases',
      'PUT',
      { fix_ids, affects_ids },
      issue.version,
    )
  const done = async (issue: IssueDetail) => {
    const path = '/issues/' + issue.id + '/transitions'
    for (const code of ['DOING', 'REVIEW', 'DONE']) {
      const tr = (await session.call<{ data: Transition[] }>(path)).data.find(
        (t) => t.to_status.code === code,
      )!
      issue = await session.call<IssueDetail>(
        path,
        'POST',
        { transition_id: tr.id, fields: code === 'DONE' ? { resolution_id: p.resolutions[0]!.id } : {} },
        issue.version,
      )
    }
    return issue
  }
  return {
    ...session,
    p,
    project,
    create,
    release,
    set,
    done,
    base: '/t/north/p/' + key,
    dialog: page.getByRole('dialog'),
  }
}
export async function capture(page: Page, name: string) {
  expect(
    await page.evaluate(() =>
      Math.max(
        ...[
          document.documentElement,
          ...document.querySelectorAll('dialog[open],.page,.release-view,.release-sheet'),
        ].map((el) => el.scrollWidth - el.clientWidth),
      ),
    ),
  ).toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    animations: 'disabled',
    fullPage: true,
  })
}
