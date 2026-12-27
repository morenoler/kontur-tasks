import { expect, test, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { origin, signIn } from './m1-api.js'

const path = '/t/north/search'

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const overflow = await page.evaluate(() => {
    const elements = [document.documentElement, ...document.querySelectorAll('dialog[open],main,.page')]
    return Math.max(...elements.map((e) => e.scrollWidth - e.clientWidth))
  })
  expect(
    overflow,
    'Горизонтальная прокрутка допустима внутри таблицы, но не всей страницы',
  ).toBeLessThanOrEqual(1)
  await page.screenshot({
    path: test.info().outputPath(name + '.png'),
    animations: 'disabled',
    fullPage: true,
  })
}

async function setup(page: Page, key: string) {
  const { call, me } = await signIn(page)
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Поиск заказов ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const type_id = project.types.find((item) => item.code === 'BUG')!.id
  for (const [summary, assignee_id, due_date] of [
    ['Оплата картой', me.user.id, '2027-01-15'],
    ['Банковский перевод', null, '2027-01-10'],
  ] as const) {
    await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      summary,
      assignee_id,
      type_id,
      due_date,
    })
  }
  // The fixture API creates its project outside React Query's local cache.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Моя работа' })).toBeVisible()
}

async function openSearch(page: Page, mobile: boolean) {
  if (mobile) await page.getByRole('button', { name: 'Открыть меню' }).click()
  await page.getByRole('navigation').getByRole('link', { name: 'Поиск задач', exact: true }).click()
  await expect(page).toHaveURL(origin + path)
  await expect(page.getByRole('heading', { name: 'Поиск задач', exact: true })).toBeVisible()
}

async function search(page: Page, jql: string, status = 200) {
  const input = page.getByRole('textbox', { name: 'Запрос JQL' })
  await input.fill(jql)
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const request = response.request()
      return (
        response.url().endsWith('/search') &&
        request.method() === 'POST' &&
        request.postDataJSON()?.jql === jql
      )
    }),
    input.press('Control+Enter'),
  ])
  expect(response.status()).toBe(status)
  await expect(input).toHaveValue(jql)
  return response
}

async function submitFilter(page: Page, method: 'POST' | 'PATCH' | 'DELETE') {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === method && /\/filters(?:\/[0-9a-f-]+)?$/.test(r.url()),
    ),
    page
      .getByRole('dialog')
      .getByRole('button', { name: method === 'DELETE' ? 'Удалить' : 'Сохранить', exact: true })
      .press('Enter'),
  ])
  expect(response.ok(), method + ' /filters · ' + response.status()).toBeTruthy()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  return response
}

test('W4-01 W4-02 W4-03 W4-05 B2-05: конструктор, JQL, сохранение столбцов и приватность фильтра', async ({
  page,
  browser,
}) => {
  const mobile = test.info().project.name === 'mobile'
  const key = mobile ? 'JQLM' : 'JQLD'
  const name = 'Мои платежи ' + key
  await setup(page, key)
  await openSearch(page, mobile)

  const main = page.getByRole('main')
  const table = main.getByRole('table', { name: 'Список задач' })
  const resultKeys = table.getByRole('link', { name: new RegExp('^' + key + '-[0-9]+$') })
  const first = main.getByRole('group', { name: 'Условие 1' })
  await first.getByRole('combobox', { name: 'Поле' }).selectOption('project')
  await first.getByRole('combobox', { name: 'Значение · Проект' }).selectOption(key)
  await main.getByRole('button', { name: 'Условие', exact: true }).click()
  const second = main.getByRole('group', { name: 'Условие 2' })
  await second.getByRole('combobox', { name: 'Поле' }).selectOption('assignee')
  await second.getByRole('combobox', { name: 'Значение · Исполнитель' }).selectOption('currentUser()')
  await main.getByRole('button', { name: 'Найти', exact: true }).press('Enter')
  await expect(resultKeys).toHaveText([key + '-1'])
  await expect(table.getByRole('row')).toHaveCount(2)
  await capture(page, 'builder')
  await main.getByRole('button', { name: 'JQL', exact: true }).click()
  const editor = main.getByRole('textbox', { name: 'Запрос JQL' })
  const builder = main.getByRole('button', { name: 'Конструктор' })
  await expect(editor).toHaveValue('project = "' + key + '" AND assignee = currentUser()')
  const broken = 'project = ' + key + ' AND (assignee ='
  const failure = await search(page, broken, 422)
  const diagnostic = (await failure.json()).errors[0]
  expect(diagnostic).toMatchObject({ field: 'jql', position: broken.length + 1, expected: 'value' })
  const error = main.getByRole('alert')
  await expect(error).toContainText('Проверьте синтаксис запроса')
  await expect(error).toContainText(diagnostic.message)
  await expect(error).toContainText('Позиция ' + diagnostic.position)
  await expect(error).toContainText('Ожидается ' + diagnostic.expected)
  await expect(table).toHaveCount(0)
  await capture(page, 'invalid-query')

  await search(page, 'project = ' + key + ' AND summary ~ "отсутствующий заказ"')
  await expect(main.getByText('Ничего не найдено', { exact: true })).toBeVisible()
  const query = 'project = ' + key + ' AND (assignee = currentUser() OR assignee IS EMPTY) ORDER BY due ASC'
  await search(page, query)
  await expect(builder).toBeDisabled()
  await expect(main.getByText('Это выражение можно изменить в режиме JQL.')).toBeVisible()
  await expect(resultKeys).toHaveText([key + '-2', key + '-1'])
  await main.getByRole('button', { name: 'Столбцы' }).click()
  const reporterToggle = main.getByRole('checkbox', { name: 'Заявитель' })
  await reporterToggle.press('Space')
  // The selected columns come from the router after the URL update is committed.
  await expect(reporterToggle).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(reporterToggle).toBeHidden()
  const reporter = table.getByRole('columnheader', { name: 'Заявитель' })
  await expect(reporter).toBeVisible()
  await capture(page, 'advanced-query')

  await main.getByRole('button', { name: 'Сохранить фильтр' }).press('Enter')
  const dialog = page.getByRole('dialog')
  const title = dialog.getByRole('textbox', { name: 'Название фильтра' })
  await expect(title).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Сохранить', exact: true })).toBeDisabled()
  await title.fill(name)
  await expect(dialog.getByText(query, { exact: true })).toBeVisible()
  const created = await submitFilter(page, 'POST')
  const filter = await created.json()
  expect(filter).toMatchObject({ name, jql: query, version: 1 })
  expect(filter.columns).toContain('reporter')
  const url = origin + path + '?filter_id=' + filter.id
  await expect(page).toHaveURL(url)
  await page.reload()
  await expect(main.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(editor).toHaveValue(query)
  await expect(reporter).toBeVisible()
  await expect(resultKeys).toHaveText([key + '-2', key + '-1'])

  const other = await browser.newPage({
    baseURL: origin,
    viewport: page.viewportSize(),
    locale: 'ru-RU',
    isMobile: process.env.KONTUR_BROWSER !== 'firefox' && mobile,
    hasTouch: mobile,
  })
  try {
    await signIn(other, 'owner@north.test')
    await other.goto(url)
    await expect(other.getByRole('main').getByRole('alert')).toContainText(
      'Страница не найдена или доступ к ней закрыт',
    )
    await expect(other.getByText(name, { exact: true })).toHaveCount(0)
    await expect(other.getByRole('textbox', { name: 'Запрос JQL' })).toHaveCount(0)
    await other.getByRole('button', { name: 'Мои фильтры' }).click()
    await expect(other.getByText('Нет сохранённых фильтров')).toBeVisible()
  } finally {
    await other.close()
  }

  const edited = 'Входящие ' + key
  await main.getByRole('button', { name: 'Изменить фильтр' }).click()
  await expect(title).toHaveValue(name)
  await title.fill(edited)
  const changed = await submitFilter(page, 'PATCH')
  expect(await changed.json()).toMatchObject({ id: filter.id, name: edited, jql: query, version: 2 })
  await expect(main.getByRole('heading', { name: edited, exact: true })).toBeVisible()
  await page.goto(path)
  await main.getByRole('button', { name: 'Мои фильтры' }).click()
  await main.getByRole('link', { name: edited, exact: true }).click()
  await expect(page).toHaveURL(url)
  await expect(editor).toHaveValue(query)
  await main.getByRole('button', { name: 'Удалить фильтр' }).click()
  await expect(dialog.getByText(edited, { exact: true })).toBeVisible()
  await expect(dialog.getByText(/Все задачи сохранятся/)).toBeVisible()
  await capture(page, 'delete-filter')
  await submitFilter(page, 'DELETE')
  await expect(page).toHaveURL(origin + path)
  await expect(resultKeys).toHaveCount(2)
  await page.goto(url)
  await expect(main.getByRole('alert')).toContainText('Страница не найдена или доступ к ней закрыт')
})
