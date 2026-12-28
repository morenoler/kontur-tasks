import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { Release, ReleaseDetail } from '../../packages/contracts/src/releases.js'
import { signIn } from './m1-api.js'
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
async function setup(page: Page, prefix: string) {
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
async function capture(page: Page, name: string) {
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
test('T10 P4-01 P4-03 AC-P4-01: версия обнаружения и версия исправления, слияние без повторов', async ({
  page,
}) => {
  const { base, create, release, call, dialog } = await setup(page, 'REL')
  const old = await release('2.1')
  const issue = await create('Регрессия')
  await page.goto(base + '/summary')
  await page.getByRole('link', { name: 'Версии', exact: true }).click({ timeout: 5000 })
  await button(page, 'Создать версию').click()
  await dialog.getByLabel('Название версии').fill('2.2')
  await dialog.getByLabel('Дата выпуска').fill('2027-03-18')
  await button(dialog, 'Сохранить').click()
  await expect(page.locator('.release-sheet h2')).toHaveText('2.2')
  await page.goto('/t/north/i/' + issue.key)
  await button(page, 'Изменить версии').click()
  await dialog.getByLabel('Обнаружено в · 2.1').check()
  await dialog.getByLabel('Исправить в · 2.2').check()
  await capture(page, 'release-roles')
  await button(dialog, 'Сохранить').click()
  await expect(dialog).toHaveCount(0)
  const saved = await call<IssueDetail>('/issues/' + issue.id)
  expect(saved.releases.affects[0]?.id).toBe(old.id)
  expect(saved.releases.fix[0]?.name).toBe('2.2')
  await page.goto(base + '/releases')
  await button(page, 'Открыть 2.1').click()
  await button(page, 'Известные проблемы').click()
  await expect(page.locator('.release-sheet').getByText(issue.key)).toBeVisible()
  await button(page, 'Объединить').click()
  await dialog.getByLabel('Целевая версия').selectOption(saved.releases.fix[0]!.id)
  await button(dialog, 'Подтвердить объединение').click()
  await expect(dialog).toHaveCount(0)
  const result = await call<IssueDetail>('/issues/' + issue.id)
  expect(result.releases.fix).toEqual(result.releases.affects)
  await expect(button(page, 'Открыть 2.1')).toHaveCount(0)
})
test('T10 P4-01 P4-02 P4-03 AC-P4-02: готовность, конфликт подтверждения, перенос, снимок и архив', async ({
  page,
}) => {
  const { base, create, done, release, set, call, dialog } = await setup(page, 'PUB')
  const first = await release('2.2'),
    next = await release('2.3')
  for (let n = 1; n <= 3; n++) await set(await done(await create('Исправлено ' + n)), [first.id])
  const open = await set(await create('Не готово'), [first.id])
  await page.goto(base + '/releases')
  await button(page, 'Открыть 2.2').click({ timeout: 5000 })
  await expect(page.locator('.release-progress')).toContainText('75')
  await capture(page, 'release-review')
  await button(page, 'Выпустить').click()
  await dialog.getByLabel('Целевая версия').selectOption(next.id)
  await expect(button(dialog, 'Подтвердить выпуск')).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await call('/issues/' + open.id, 'PATCH', { summary: 'Новая оценка' }, open.version)
  await button(dialog, 'Подтвердить выпуск').click()
  await expect(dialog.getByRole('alert')).toContainText('Расчёт устарел')
  await button(dialog, 'Пересчитать').click()
  await expect(dialog).toContainText('Новая оценка')
  await dialog.getByLabel('Целевая версия').selectOption(next.id)
  await dialog.getByRole('checkbox').check()
  await capture(page, 'release-publish')
  await button(dialog, 'Подтвердить выпуск').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.release-sheet')).toContainText('Выпущена')
  await button(page, 'Снимок выпуска').click()
  await expect(page.locator('.release-sheet .release-items a')).toHaveCount(3)
  expect((await call<ReleaseDetail>('/releases/' + next.id)).data[0]?.id).toBe(open.id)
  async function confirm(action: 'archive' | 'restore') {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === 'POST' &&
          new URL(r.url()).pathname.endsWith('/releases/' + first.id + '/' + action),
      ),
      button(dialog, 'Подтвердить').click(),
    ])
    expect(response.ok()).toBe(true)
    await expect(dialog).toHaveCount(0)
    // The phone layout hides the list while a release is open. Verify
    // navigation and the actual directory before testing absence.
    await expect(page).toHaveURL(
      (url) =>
        !url.searchParams.has('release_id') &&
        (url.searchParams.get('archived') === 'true') === (action === 'restore'),
    )
    await expect(page.locator('.release-list')).toBeVisible()
    await expect(button(page, 'Открыть 2.2')).toHaveCount(0)
  }
  await button(page, 'В архив').click()
  await confirm('archive')
  await expect(button(page, 'Открыть 2.3')).toBeVisible()
  await button(page, 'Архив версий').click()
  await button(page, 'Открыть 2.2').click()
  await button(page, 'Восстановить').click()
  await confirm('restore')
  await button(page, 'Все версии').click()
  await expect(button(page, 'Открыть 2.2')).toBeVisible()
  expect((await call<ReleaseDetail>('/releases/' + first.id)).release.archived_at).toBeNull()
})
