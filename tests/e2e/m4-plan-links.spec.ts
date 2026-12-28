import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { Plan } from '../../packages/contracts/src/plans.js'
import { checkPage } from './accessibility.js'
import { btn, capture, setup } from './m3-analytics-helpers.js'

async function fixture(page: Page, prefix: string) {
  const { create, project, call, me, key } = await setup(page, prefix)
  await call(
    '/projects/' + project.id + '/permission-scheme',
    'PUT',
    {
      bindings: [],
      grants: [{ subject: { user_id: me.user.id }, action: 'plan.manage', effect: 'ALLOW' }],
    },
    1,
  )
  const one = await create('Оценить макет')
  const two = await create('Выпустить продукт')
  const input = {
    start_date: '2027-01-01',
    end_date: '2027-02-28',
    timezone: 'UTC',
    sources: [{ source_type: 'PROJECT', source_id: project.id }],
  }
  const first = await call<Plan>('/plans', 'POST', { ...input, name: 'Новый план ' + key })
  const second = await call<Plan>('/plans', 'POST', {
    ...input,
    name: 'Второй план ' + key + (prefix === 'PLR' ? 'П'.repeat(94) : ''),
  })
  return { first, second, one, two, call }
}
function url(plan: Plan, scenario = plan.scenarios[0]!.id, compare?: string) {
  return (
    '/t/north/plans/' +
    plan.id +
    '?scenario=' +
    scenario +
    (compare ? '&tab=compare&compare_to=' + compare : '')
  )
}

test('P3-01 B2-03 B2-05: неверная ссылка на сценарий не открывает и не изменяет другой вариант', async ({
  page,
}) => {
  const { first, second } = await fixture(page, 'PLA')
  const loads: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/scenarios/')) loads.push(r.url())
  })
  for (const id of [
    second.scenarios[0]!.id,
    'missing',
    '',
    first.scenarios[0]!.id + '&scenario=' + randomUUID(),
    randomUUID(),
  ]) {
    await page.goto(url(first, id))
    await expect(page.getByRole('alert')).toContainText('Сценарий из ссылки недоступен')
    await expect(btn(page, 'Применить к задачам')).toHaveCount(0)
    await expect(page.locator('.plan-timeline')).toHaveCount(0)
    await expect(page.getByRole('main')).not.toContainText(second.name)
  }
  expect(loads).toHaveLength(0)
  await page.getByRole('combobox', { name: 'Сценарий', exact: true }).selectOption(first.scenarios[0]!.id)
  await expect(page.locator('.plan-timeline')).toBeVisible()
  await expect(page).toHaveURL((u) => u.searchParams.get('scenario') === first.scenarios[0]!.id)
})

test('P3-01 B2-03 B2-05 Q1-08: сравнение по прямой ссылке за первой страницей каталога, поиск и смена сторон', async ({
  page,
}) => {
  const { first, second, one, two, call } = await fixture(page, 'PLC')
  const { data } = await call<{ data: Plan[] }>('/plans?limit=1')
  const [now, before] = data[0]?.id === second.id ? [second, first] : [first, second]
  const active = now.scenarios[0]!
  const baseline = before.scenarios[0]!
  await call(
    '/scenarios/' + active.id,
    'PATCH',
    {
      name: 'Поставка в феврале',
      changes: [
        { issue_id: one.id, included: false },
        { issue_id: two.id, start_date: '2027-02-01', due_date: '2027-02-10' },
      ],
    },
    active.version,
  )
  const tab = await page.context().newPage()
  let pages = 0
  await tab.route('**/api/v1/tenants/*/plans', async (route) => {
    pages++
    const response = await route.fetch({ url: route.request().url() + '?limit=1' })
    await route.fulfill({ response })
  })
  await tab.goto(url(now, active.id, baseline.id))
  const diff = tab.locator('.plan-differences')
  await expect(diff).toContainText(before.name)
  await expect(diff).toContainText('Поставка в феврале')
  await expect(tab.getByRole('combobox', { name: 'Сравнить с', exact: true })).toHaveValue(baseline.id)
  await expect(diff).toContainText(one.key)
  await expect(diff).toContainText(two.key)
  await expect.poll(() => pages).toBe(1)
  await checkPage(tab)
  await diff.scrollIntoViewIfNeeded()
  await capture(tab, 'plan-comparison')
  await btn(tab, 'Исключены · 1').click()
  await expect(diff).not.toContainText(two.key)
  await expect(diff).toContainText(one.key)
  const search = tab.getByRole('searchbox', { name: 'Поиск по изменениям' })
  await search.fill('выпустить')
  await expect(diff).toContainText('Нет совпадений')
  await btn(tab, 'Сбросить фильтры').click()
  await expect(search).toHaveValue('')
  await search.fill(two.key.toLowerCase())
  await expect(diff).not.toContainText(one.key)
  await expect(diff).toContainText(two.key)
  const task = diff.getByRole('link', { name: two.key + ' · ' + two.summary, exact: true })
  await tab.bringToFront()
  await task.focus()
  await expect(task).toBeFocused()
  await tab.keyboard.press('Enter')
  const card = tab.getByRole('dialog')
  await expect(card.getByRole('heading', { name: two.summary })).toBeVisible()
  await tab.keyboard.press('Escape')
  await expect(card).toBeHidden()
  await expect(task).toBeFocused()
  await expect(search).toHaveValue(two.key.toLowerCase())
  const flip = tab.getByRole('link', { name: 'Поменять местами' })
  await flip.focus()
  await tab.keyboard.press('Enter')
  await expect(tab).toHaveURL(
    (u) =>
      u.pathname.endsWith('/plans/' + before.id) &&
      u.searchParams.get('scenario') === baseline.id &&
      u.searchParams.get('compare_to') === active.id,
  )
  await expect(btn(tab, 'Добавлены · 1')).toBeVisible()
  await expect(diff).toContainText(one.key)
  await tab.goBack()
  await expect(btn(tab, 'Исключены · 1')).toBeVisible()
  await expect(diff).toContainText(before.name)
})

test('P3-01 B2-05: неоднозначная ссылка сравнения не подменяет выбранный сценарий, ошибку можно исправить', async ({
  page,
}) => {
  const { first, second } = await fixture(page, 'PLR')
  const id = first.scenarios[0]!.id
  const other = second.scenarios[0]!.id
  for (const compare of [id.toUpperCase(), 'missing', other + '&compare_to=' + other]) {
    await page.goto(url(first, id, compare))
    await expect(page.getByRole('alert')).toHaveText('В ссылке не указаны два разных сценария.')
    await expect(btn(page, 'Применить к задачам')).toHaveCount(0)
  }
  await btn(page, 'Выбрать другой сценарий для сравнения').click()
  await expect(page).toHaveURL(
    (u) => !u.searchParams.has('compare_to') && u.searchParams.get('scenario') === id,
  )
  const choose = page.getByRole('combobox', { name: 'Сравнить с', exact: true })
  await choose.selectOption(other)
  const result = page.locator('.plan-differences')
  await expect(result).toContainText(second.name)
  await expect(result).toContainText('Различий нет')
  await checkPage(page)
  await capture(page, 'plan-identical')
  await page.goto(url(first, id.toUpperCase(), randomUUID()))
  await expect(result).toHaveCount(0)
  await expect(page.getByRole('main')).not.toContainText(second.name)
  await btn(page, 'Выбрать другой сценарий для сравнения').click()
  await expect(choose).toHaveValue('')
  await expect(page.getByRole('combobox', { name: 'Сценарий', exact: true })).toHaveValue(id)
})
