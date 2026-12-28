import { expect, test, type Page } from '@playwright/test'
import type { Dashboard, DashboardWidget } from '../../packages/contracts/src/dashboards.js'
import { checkAccessibility } from './accessibility.js'
import { origin, signIn } from './m1-api.js'
import { btn, capture, setup } from './m3-analytics-helpers.js'

function metric(source_id: string, title: string): DashboardWidget {
  return {
    source_id,
    title,
    source_type: 'PROJECT',
    type: 'NUMBER',
    metric: 'COUNT',
    width: 6,
    height: 2,
    period: 'ALL',
    days: 30,
    group_fields: [],
  }
}
async function rename(page: Page, from: string, to: string) {
  const item = page.getByRole('article', { name: from, exact: true })
  await btn(item, 'Настроить виджет').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Название виджета').fill(to)
  await btn(dialog, 'Готово').press('Enter')
  await expect(page.getByRole('article', { name: to, exact: true })).toBeVisible()
}

test('P5-07 B2-05 Q1-08: два редактора сохраняют разные правки, выбирают вариант конфликта и проверяют итог до записи', async ({
  page,
  browser,
}) => {
  test.setTimeout(120000)
  const { call, me, project, key } = await setup(page, 'DCR')
  const peer = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const editor = await signIn(peer, 'ivan@north.test')
    await call(
      '/projects/' + project.id + '/members',
      'PUT',
      {
        members: [
          { user_id: me.user.id, role: 'project_admin' },
          { user_id: editor.me.user.id, role: 'viewer' },
        ],
      },
      project.version,
    )
    const widgets = ['Общее', 'Входящие', 'Завершено'].map((name) => metric(project.id, name))
    const panel = await call<Dashboard>('/dashboards', 'POST', {
      name: 'Сводка ' + key,
      visibility: 'SHARED',
      project_id: null,
      grants: [{ subject_id: editor.me.user.id, role: 'EDIT' }],
      widgets,
    })
    const path = '/dashboards/' + panel.id
    await page.bringToFront()
    await page.goto('/t/north' + path)
    await btn(page, 'Изменить раскладку').click()
    await rename(page, 'Общее', 'Мой итог')
    await rename(page, 'Входящие', 'Обработать')
    const changed = await editor.call<Dashboard>(
      path,
      'PUT',
      {
        widgets: widgets.map((w, i) => ({
          ...w,
          existing_id: panel.widgets[i]!.id,
          title: ['Итог коллеги', 'Входящие', 'Отгружено'][i],
        })),
      },
      panel.version,
    )
    const save = btn(page, 'Сохранить раскладку')
    if (await save.isVisible()) await save.click()
    await expect(page.getByRole('alert')).toContainText('Раскладка изменилась')
    const review = page.getByRole('region', { name: 'Сравнение правок' })
    await expect(review).toBeVisible()
    await expect(review).toContainText('Итог коллеги')
    await expect(review).toContainText('Мой итог')
    await expect(review).toContainText('Обработать')
    await expect(review).toContainText('Отгружено')
    await review.getByRole('combobox', { name: /Версия виджета/ }).selectOption('mine')
    await checkAccessibility(page)
    await capture(page, 'dashboard-review')
    await btn(page, 'Перенести в черновик').press('Enter')
    await expect(page.getByRole('article', { name: 'Мой итог' })).toBeVisible()
    await expect(page.getByRole('article', { name: 'Обработать' })).toBeVisible()
    await expect(page.getByRole('article', { name: 'Отгружено' })).toBeVisible()
    expect((await call<Dashboard>(path)).version).toBe(changed.version)
    await save.click()
    await expect(btn(page, 'Изменить раскладку')).toBeVisible()
    const result = await editor.call<Dashboard>(path)
    expect(result.version).toBe(changed.version + 1)
    expect(result.widgets.map((w) => 'title' in w && w.title)).toEqual([
      'Мой итог',
      'Обработать',
      'Отгружено',
    ])
    expect(result.widgets.map((w) => w.id)).toEqual(panel.widgets.map((w) => w.id))
  } finally {
    await peer.close()
  }
})

test('P5-07 B2-05: повтор после потери сети сохраняет перестановку виджетов и правку названия панели', async ({
  page,
}) => {
  const { call, project, key } = await setup(page, 'DNT')
  const panel = await call<Dashboard>('/dashboards', 'POST', {
    name: 'Выпуски ' + key,
    visibility: 'PRIVATE',
    project_id: null,
    widgets: [metric(project.id, 'Лето'), metric(project.id, 'Осень')],
  })
  const path = '/dashboards/' + panel.id
  await page.goto('/t/north' + path)
  await btn(page, 'Изменить раскладку').click()
  await btn(page.getByRole('article', { name: 'Осень' }), 'Переместить выше').press('Enter')
  await call(path, 'PUT', { name: 'Поставки ' + key }, panel.version)
  await page.route('**' + path + '/review', (route) => route.abort('failed'), { times: 1 })
  const save = btn(page, 'Сохранить раскладку')
  if (await save.isVisible()) await save.click()
  await btn(page, 'Повторить').click()
  await btn(page, 'Перенести в черновик').click()
  await expect(page.getByRole('heading', { name: 'Поставки ' + key })).toBeVisible()
  await expect(page.getByRole('article').first()).toHaveAccessibleName('Осень')
  await page.route(
    '**' + path,
    (route) => (route.request().method() === 'PUT' ? route.abort('failed') : route.continue()),
    { times: 1 },
  )
  await save.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('article').first()).toHaveAccessibleName('Осень')
  expect((await call<Dashboard>(path)).version).toBe(panel.version + 1)
  await save.click()
  await expect(btn(page, 'Изменить раскладку')).toBeVisible()
  const updated = await call<Dashboard>(path)
  expect(updated.widgets.map((w) => w.id)).toEqual(panel.widgets.map((w) => w.id).reverse())
  expect(updated.version).toBe(panel.version + 2)
})

test('P5-07 B2-05: сбой фоновой загрузки не закрывает редактор, сохранённый ответ не дублируется при повторе', async ({
  page,
}) => {
  const { call, project, key } = await setup(page, 'DBF')
  const panel = await call<Dashboard>('/dashboards', 'POST', {
    name: 'Итоги ' + key,
    visibility: 'PRIVATE',
    project_id: null,
    widgets: [metric(project.id, 'До изменения')],
  })
  const path = '/dashboards/' + panel.id
  await page.goto('/t/north' + path)
  await btn(page, 'Изменить раскладку').click()
  await rename(page, 'До изменения', 'Черновик')
  // Return to a stale tab. Only the first background read is interrupted.
  await page.route('**' + path, (route) => route.abort('failed'), { times: 1 })
  await page.clock.setFixedTime(new Date(Date.now() + 60_000))
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  const retry = btn(page, 'Повторить')
  const draft = page.getByRole('article', { name: 'Черновик' })
  await expect(retry).toBeVisible()
  await expect(draft).toBeVisible()
  await retry.click()
  await expect(retry).toHaveCount(0)
  await expect(draft).toBeVisible()
  const save = btn(page, 'Сохранить раскладку')
  const keys: string[] = []
  await page.route('**' + path, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    keys.push(route.request().headers()['idempotency-key']!)
    if (keys.length === 1) {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      return route.abort('failed')
    }
    return route.continue()
  })
  await save.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(draft).toBeVisible()
  await save.click()
  await expect(btn(page, 'Изменить раскладку')).toBeVisible()
  expect(keys[0]).toBeTruthy()
  expect(keys).toEqual([keys[0], keys[0]])
  expect((await call<Dashboard>(path)).version).toBe(panel.version + 1)
  await page.reload()
  await expect(draft).toBeVisible()
})

test('P5-07 AC-P5-04: закрытый источник исчезает из сравнения и остаётся на панели при переносе других правок', async ({
  page,
  browser,
}) => {
  test.setTimeout(105000)
  const { call, project, key, me } = await setup(page, 'DPM')
  const peer = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const editor = await signIn(peer, 'ivan@north.test')
    await call(
      '/projects/' + project.id + '/members',
      'PUT',
      {
        members: [
          { user_id: me.user.id, role: 'project_admin' },
          { user_id: editor.me.user.id, role: 'viewer' },
        ],
      },
      project.version,
    )
    const filter = await call<{ id: string }>('/filters', 'POST', {
      name: 'Личный источник ' + key,
      jql: 'project=' + key,
      columns: ['key', 'summary'],
    })
    const widgets = [metric(project.id, 'Все записи'), metric(project.id, 'Запросы')]
    const panel = await call<Dashboard>('/dashboards', 'POST', {
      name: 'Обзор ' + key,
      visibility: 'SHARED',
      project_id: null,
      grants: [{ subject_id: editor.me.user.id, role: 'EDIT' }],
      widgets,
    })
    const path = '/dashboards/' + panel.id
    await peer.bringToFront()
    await peer.goto('/t/north' + path)
    await btn(peer, 'Изменить раскладку').click()
    await rename(peer, 'Все записи', 'Мой старый заголовок')
    await rename(peer, 'Запросы', 'Все обращения')
    const updated = await call<Dashboard>(
      path,
      'PUT',
      {
        widgets: [
          {
            ...widgets[0],
            existing_id: panel.widgets[0]!.id,
            source_type: 'FILTER',
            source_id: filter.id,
            title: 'Только для владельца',
          },
          { ...widgets[1], existing_id: panel.widgets[1]!.id },
        ],
      },
      panel.version,
    )
    const save = btn(peer, 'Сохранить раскладку')
    if (await save.isVisible()) await save.click()
    const main = peer.getByRole('main')
    await expect(main.getByText(/Некоторые источники недоступны/)).toBeVisible()
    await expect(main).toContainText('Все обращения')
    for (const hidden of ['Только для владельца', filter.id, 'Личный источник', 'Мой старый заголовок'])
      await expect(main).not.toContainText(hidden)
    await btn(peer, 'Перенести в черновик').click()
    await expect(peer.getByText('Виджет недоступен', { exact: true })).toBeVisible()
    await save.click()
    await expect(btn(peer, 'Изменить раскладку')).toBeVisible()
    const final = await call<Dashboard>(path)
    expect(final.version).toBe(updated.version + 1)
    expect(final.widgets[0]).toEqual(updated.widgets[0])
    expect(final.widgets[1]).toMatchObject({ title: 'Все обращения' })
    await btn(peer, 'Изменить раскладку').click()
    await rename(peer, 'Все обращения', 'Личная правка')
    await call(path, 'PUT', { grants: [{ subject_id: editor.me.user.id, role: 'VIEW' }] }, final.version)
    await expect(main.getByText('Все обращения', { exact: true })).toBeVisible({ timeout: 15000 })
    await expect(main).not.toContainText('Личная правка')
    await expect(save).toHaveCount(0)
    await expect(btn(peer, 'Изменить раскладку')).toHaveCount(0)
  } finally {
    await peer.close()
  }
})

test('P5-07 B2-06 B2-05: архивная панель доступна только для чтения, удаление показывает состав и возвращает фокус', async ({
  page,
}) => {
  const { call, project, key } = await setup(page, 'DPA')
  const panel = await call<Dashboard>('/dashboards', 'POST', {
    name: 'Отдел ' + key,
    visibility: 'PROJECT',
    project_id: project.id,
    widgets: [metric(project.id, 'В работе'), metric(project.id, 'Ожидают')],
  })
  const href = '/t/north/dashboards/' + panel.id
  const path = '/projects/' + project.id
  const archived = await call<{ version: number }>(path + '/archive', 'POST', undefined, project.version)
  await page.goto(href)
  await expect(page.getByRole('heading', { name: panel.name })).toBeVisible()
  const change = btn(page, 'Изменить раскладку')
  const remove = btn(page, 'Удалить панель')
  await expect(change).toHaveCount(0)
  await expect(remove).toHaveCount(0)
  await page.getByRole('link', { name: 'Все панели' }).click()
  await expect(page.getByRole('heading', { name: 'Панели', exact: true })).toBeVisible()
  await expect(page.locator('a[href="' + href + '"]')).toHaveCount(0)
  await call(path + '/restore', 'POST', undefined, archived.version)
  await page.goto(href)
  await expect(change).toBeVisible()
  await remove.press('Enter')
  const confirm = page.getByRole('dialog')
  await expect(confirm).toContainText(panel.name)
  await expect(confirm).toContainText('Будет удалено виджетов · 2')
  await checkAccessibility(page)
  await page.keyboard.press('Escape')
  await expect(remove).toBeFocused()
  expect((await call<Dashboard>('/dashboards/' + panel.id)).version).toBe(panel.version)
})
