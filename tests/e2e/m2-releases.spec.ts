import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProjectDetail, IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { Release, ReleaseDetail } from '../../packages/contracts/src/releases.js'
import { signIn } from './m1-api.js'
import { checkPage } from './accessibility.js'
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

test('P4-03 AC-P4-01 B2-05 Q1-08: оценка объединения учитывает обе роли один раз и требует пересчёта после изменения состава', async ({
  page,
}) => {
  const { release, set, call, create, base, dialog } = await setup(page, 'RMG')
  const from = await release('Кандидат')
  const into = await release('Июнь')
  const one = await set(await create('Первая задача'), [from.id, into.id], [from.id])
  const two = await set(await create('Вторая задача'), [], [from.id, into.id])
  await page.goto(base + '/releases')
  await button(page, 'Открыть ' + from.name).click()
  await button(page, 'Объединить').click()
  const select = dialog.getByRole('combobox', { name: 'Целевая версия' })
  const submit = button(dialog, 'Подтвердить объединение')
  await expect(submit).toBeDisabled()
  await select.selectOption(into.id)
  const review = dialog.getByRole('region', { name: 'Результат объединения' })
  await expect(review).toContainText('Будет обновлено задач · 2')
  await expect(review).toContainText('Новых связей · 1')
  await expect(review).toContainText('Совпадений · 2')
  await expect(review).toContainText(from.name)
  await expect(review).toContainText(into.name)
  await checkPage(page)
  await capture(page, 'merge-review')
  expect((await call<IssueDetail>('/issues/' + one.id)).version).toBe(one.version)
  const third = await set(await create('Третья задача'), [from.id])
  await submit.click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(submit).toBeDisabled()
  expect((await call<IssueDetail>('/issues/' + two.id)).version).toBe(two.version)
  const renew = button(dialog, 'Пересчитать')
  await renew.focus()
  await page.keyboard.press('Enter')
  await expect(select).toHaveValue(into.id)
  await expect(review).toContainText('Будет обновлено задач · 3')
  await expect(review).toContainText('Новых связей · 2')
  await submit.click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.release-sheet h2')).toHaveText(into.name)
  for (const issue of [one, two, third]) {
    const live = await call<IssueDetail>('/issues/' + issue.id)
    expect(live.version).toBe(issue.version + 1)
    expect([...live.releases.fix, ...live.releases.affects].every((r) => r.id === into.id)).toBe(true)
  }
})

test('P4-03 AC-P4-01 A3-04 B2-05: смена цели, сбой расчёта и повтор объединения после потери ответа', async ({
  page,
}) => {
  const { release, set, call, create, base, dialog } = await setup(page, 'RXN')
  const from = await release('Самостоятельная версия')
  const into = await release('Выпуск августа')
  const skip = await release('Не объединять')
  const issue = await set(await create('Расчёт и повтор'), [from.id, skip.id])
  await page.goto(base + '/releases')
  await button(page, 'Открыть ' + from.name).click()
  await button(page, 'Объединить').click()
  const select = dialog.getByRole('combobox', { name: 'Целевая версия' })
  const submit = button(dialog, 'Подтвердить объединение')
  const review = dialog.getByRole('region', { name: 'Результат объединения' })
  const alert = dialog.getByRole('alert')
  const path = '**/releases/' + from.id + '/merge'
  const preview = path + '/preview'
  let releaseFirst!: () => void
  const hold = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let attempts = 0
  await page.route(preview, async (r) => {
    attempts++
    if (attempts === 2) return r.abort('failed')
    if (attempts !== 1) return r.continue()
    const response = await r.fetch()
    await hold
    await r.fulfill({ response })
  })
  await select.selectOption(skip.id)
  await expect.poll(() => attempts).toBe(1)
  await expect(submit).toBeDisabled()
  await select.selectOption(into.id)
  await expect(alert).toBeVisible()
  await expect(submit).toBeDisabled()
  await expect(select).toHaveValue(into.id)
  await button(dialog, 'Повторить').click()
  await expect(review).toContainText('Новых связей · 1')
  const late = page.waitForResponse(
    (r) => r.url().endsWith('/merge/preview') && r.request().postDataJSON().target_id === skip.id,
  )
  releaseFirst()
  await (await late).finished()
  await expect(review).toContainText(into.name)
  await expect(review).not.toContainText(skip.name)
  await expect(submit).toBeEnabled()
  const keys: string[] = []
  await page.route(path, async (r) => {
    expect(r.request().postDataJSON().target_id).toBe(into.id)
    keys.push(r.request().headers()['idempotency-key']!)
    if (keys.length > 1) return r.continue()
    const response = await r.fetch()
    expect(response.ok()).toBe(true)
    return r.abort('failed')
  })
  await submit.click()
  await expect(alert).toBeVisible()
  await expect(select).toHaveValue(into.id)
  await submit.click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.release-sheet h2')).toHaveText(into.name)
  expect(keys[0]).toBeTruthy()
  expect(keys).toEqual([keys[0], keys[0]])
  const live = await call<IssueDetail>('/issues/' + issue.id)
  expect(live.version).toBe(issue.version + 1)
  expect(live.releases.fix.map((r) => r.id).sort()).toEqual([skip.id, into.id].sort())
})

test('P4-02 AC-P4-02 B2-05: ошибка пересчёта не разрешает выпуск по предыдущему составу', async ({
  page,
}) => {
  const { release, set, call, done, create, base, dialog } = await setup(page, 'RPF')
  const version = await release('Март')
  await set(await done(await create('Готово к выпуску')), [version.id])
  await page.goto(base + '/releases')
  await button(page, 'Открыть ' + version.name).click()
  await button(page, 'Выпустить').click()
  const submit = button(dialog, 'Подтвердить выпуск')
  await expect(submit).toBeEnabled()
  const url = '/releases/' + version.id
  await call(url, 'PATCH', { name: 'Начало апреля' }, version.version + 1)
  await submit.click()
  await expect(button(dialog, 'Пересчитать')).toBeVisible()
  let blocked = true
  await page.route('**' + url + '/readiness', (route) => (blocked ? route.abort('failed') : route.continue()))
  await button(dialog, 'Пересчитать').click()
  await expect(button(dialog, 'Повторить')).toBeVisible()
  await expect(submit).toBeDisabled()
  expect((await call<ReleaseDetail>(url)).release.state).toBe('PLANNED')
  blocked = false
  await button(dialog, 'Повторить').click()
  await expect(dialog).toHaveAccessibleName('Выпустить · Начало апреля')
  await expect(dialog.getByRole('region', { name: 'Состав выпуска' })).toContainText('В снимке · 1')
  await expect(submit).toBeEnabled()
  await submit.click()
  await expect(dialog).toHaveCount(0)
  expect((await call<ReleaseDetail>(url)).snapshot?.items).toHaveLength(1)
})

test('P4-02 AC-P4-02 B2-05 Q1-08: видимый результат выпуска обновляется при переносе и сохранении открытых задач', async ({
  page,
}) => {
  const { release, set, call, done, create, base, dialog } = await setup(page, 'RPS')
  const from = await release('Апрель')
  const target = await release('Май')
  await set(await done(await create('Доставлено')), [from.id])
  const open = await set(await create('Требуется проверка'), [from.id])
  await page.goto(base + '/releases')
  await button(page, 'Открыть ' + from.name).click()
  await button(page, 'Выпустить').click()
  const result = dialog.getByRole('region', { name: 'Состав выпуска' })
  const submit = button(dialog, 'Подтвердить выпуск')
  const select = dialog.getByLabel('Целевая версия')
  const acknowledged = dialog.getByRole('checkbox')
  await expect(result).toContainText('В снимке · 1')
  await expect(result).toContainText('Будет перенесено · 1')
  await select.selectOption(target.id)
  await acknowledged.check()
  await call('/releases/' + target.id, 'PATCH', { name: 'Конец мая' }, target.version)
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('Расчёт устарел')
  await button(dialog, 'Пересчитать').click()
  await expect(select).toHaveValue(target.id)
  await expect(select.locator('option:checked')).toHaveText('Конец мая')
  await expect(acknowledged).not.toBeChecked()
  await expect(submit).toBeDisabled()
  await dialog.getByLabel('Открытые задачи').selectOption('KEEP')
  await expect(result).toContainText('В снимке · 2')
  await expect(result).toContainText('Будет перенесено · 0')
  await expect(result).toContainText('Открытых в снимке · 1')
  const reason = dialog.getByLabel('Причина')
  await reason.fill('Есть обходной путь')
  await acknowledged.check()
  await call('/issues/' + open.id, 'PATCH', { summary: 'Повторная проверка' }, open.version)
  await submit.click()
  await button(dialog, 'Пересчитать').click()
  await expect(acknowledged).not.toBeChecked()
  await expect(dialog).toContainText('Повторная проверка')
  await expect(reason).toHaveValue('Есть обходной путь')
  await expect(submit).toBeDisabled()
  await acknowledged.check()
  await expect(result).toContainText('Предупреждения · 1 из 1')
  await checkPage(page)
  await capture(page, 'publish-summary')
  await submit.click()
  await expect(dialog).toHaveCount(0)
  await button(page, 'Снимок выпуска').click()
  await expect(page.locator('.release-sheet')).toContainText('Есть обходной путь')
  await expect(page.locator('.release-sheet .release-items a')).toHaveCount(2)
  const snapshot = (await call<ReleaseDetail>('/releases/' + from.id)).snapshot
  expect(snapshot?.decision).toMatchObject({ open_policy: 'KEEP', reason: 'Есть обходной путь' })
  expect(snapshot?.warnings).toHaveLength(1)
})
