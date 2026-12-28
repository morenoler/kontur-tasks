import { expect, test } from '@playwright/test'
import type { Release, ReleaseReadiness } from '../../packages/contracts/src/releases.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { setup, button, capture } from './release-fixture.js'
import { checkPage } from './accessibility.js'

test('P4-01 P4-02 AC-P4-02 B2-03 B2-05 Q1-08: ссылка на снимок версии сохраняет решение, историю и перенос к другой версии', async ({
  page,
}) => {
  const { release, base, set, create, done, call } = await setup(page, 'RSH')
  const v = await release('Релиз мая'),
    next = await release('Следующий выпуск')
  const fixed = await set(await done(await create('Опубликованное название')), [v.id])
  const moved = await set(await create('Осталось проверить'), [v.id], [v.id])
  const path = '/releases/' + v.id
  const data = await call<ReleaseReadiness>(path + '/readiness')
  await call(
    path + '/publish',
    'POST',
    {
      preview_token: data.preview_token,
      acknowledged_ids: data.warnings.map((w) => w.id),
      open_policy: 'MOVE',
      target_id: next.id,
      target_version: next.version,
    },
    data.release.version,
  )
  await call('/issues/' + fixed.id, 'PATCH', { summary: 'Обновлено после публикации' }, fixed.version)
  const url = base + '/releases?release_id=' + v.id
  await page.goto(url + '&tab=snapshot')
  const snapshot = page.getByRole('region', { name: 'Решение при выпуске' })
  const items = page.locator('.release-sheet > .release-items')
  await expect(snapshot).toContainText('Доступно задач в снимке · 1')
  await expect(snapshot).toContainText('Перенесено открытых задач · 1')
  await expect(snapshot).toContainText('Открытая задача · 1')
  await expect(items).toContainText(fixed.summary)
  await expect(items).not.toContainText('Обновлено после публикации')
  await expect(items).not.toContainText(moved.summary)
  await expect(button(page, 'Снимок выпуска')).toHaveAttribute('aria-pressed', 'true')
  await checkPage(page)
  await capture(page, 'release-snapshot')
  await button(snapshot, 'Перейти к целевой версии').press('Enter')
  await expect(page.locator('.release-sheet h2')).toHaveText(next.name)
  await expect(items).toContainText(moved.key)
  await page.goBack()
  await expect(snapshot).toBeVisible()
  await button(page, 'Известные проблемы').press('Enter')
  await expect(page).toHaveURL((url) => url.searchParams.get('tab') === 'affects')
  await page.reload()
  await expect(button(page, 'Известные проблемы')).toHaveAttribute('aria-pressed', 'true')
  await expect(items).toContainText(moved.summary)
  await button(page, 'Состав').click()
  await expect(page).toHaveURL((url) => !url.searchParams.has('tab'))
  await expect(items).toContainText('Обновлено после публикации')
  await page.goBack()
  await expect(items).toContainText(moved.key)
})

test('P4-01 B2-03 B2-05: ссылка на снимок версии не подменяет проект, вкладку или неоднозначный идентификатор', async ({
  page,
}) => {
  const { release, base, call } = await setup(page, 'RLK')
  const v = await release('Назначенная версия')
  const other = await call<ProjectDetail>('/projects', 'POST', {
    key: 'O' + base.split('/').pop(),
    name: 'Сторонний проект',
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const hidden = await call<Release>('/projects/' + other.id + '/releases', 'POST', { name: 'Чужой релиз' })
  const root = base + '/releases'
  const path = root + '?release_id=' + v.id
  for (const url of [
    path + '&release_id=' + hidden.id,
    path + '&tab=snapshot&tab=affects',
    path + '&tab=lost',
    root + '?release_id=' + hidden.id,
  ]) {
    await page.goto(url)
    await expect(page.getByRole('alert')).toContainText('Версия по этой ссылке недоступна')
    await expect(page.locator('.release-view')).not.toContainText(hidden.name)
    await expect(button(page, 'Объединить')).toHaveCount(0)
    await button(page, 'К списку версий').click()
    await expect(page).toHaveURL((url) => url.pathname === root && !url.search)
    await expect(button(page, 'Открыть ' + v.name)).toBeVisible()
  }
  await page.goto(path + '&tab=snapshot')
  await expect(page.getByRole('alert')).toContainText('Снимок появится после выпуска')
  await button(page, 'Состав').click()
  await expect(page.locator('.release-sheet h2')).toHaveText(v.name)
  await expect(page.getByRole('alert')).toHaveCount(0)
})
