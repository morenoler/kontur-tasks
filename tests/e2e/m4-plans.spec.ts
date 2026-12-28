import { test, expect, type Page } from '@playwright/test'
import type { Plan, Scenario } from '../../packages/contracts/src/plans.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import type { Release, ReleaseDetail } from '../../packages/contracts/src/releases.js'
import { allocationHeader } from '../../packages/contracts/src/plan-options.js'
import { action } from './action.js'
import { checkPage } from './accessibility.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'

async function setup(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const project = await call<ProjectDetail>('/projects', 'POST', {
    name: 'Планирование ' + key,
    key,
    kind: 'SOFTWARE',
    template: 'SCRUM',
  })
  const target = '/projects/' + project.id
  await call(
    target + '/permission-scheme',
    'PUT',
    { bindings: [], grants: [{ subject: { user_id: me.user.id }, effect: 'ALLOW', action: 'plan.manage' }] },
    1,
  )
  const team = await call<{ id: string }>('/teams', 'POST', {
    name: 'Программа ' + key,
    board_id: project.board_id,
  })
  const add = (points: number, priority: string) =>
    call<IssueDetail>(target + '/issues', 'POST', {
      type_id: project.types.find((t) => t.level === 0)!.id,
      points,
      priority_id: project.priorities.find((p) => p.code === priority)!.id,
      summary: key + ' · ' + points,
    })
  const a = await add(6, 'CRITICAL'),
    b = await add(5, 'HIGH'),
    c = await add(4, 'NORMAL')
  const issue = (id: string) => call<IssueDetail>('/issues/' + id)
  const input = {
    name: 'Мобильная торговля ' + key,
    start_date: '2027-01-01',
    end_date: '2027-02-28',
    timezone: 'UTC',
    sources: [{ source_type: 'PROJECT', source_id: project.id }],
  }
  const create = async () => {
    const plan = await call<Plan>('/plans', 'POST', input)
    const route = '/scenarios/' + plan.scenarios[0]!.id
    await page.goto('/t/north/plans/' + plan.id)
    await expect(page.getByRole('heading', { name: plan.name })).toBeVisible()
    return { plan, route }
  }
  return {
    call,
    me,
    key,
    target,
    project,
    team,
    a,
    b,
    c,
    issue,
    input,
    create,
    form: page.getByRole('dialog'),
  }
}

test('P3-01 P3-03 P3-04 AC-P3-01 AC-Q2-04: два источника, ёмкость, сравнение и отзыв устаревшей публикации', async ({
  page,
}) => {
  test.setTimeout(120000)
  const { call, project, team, input, form, a, b, c, issue } = await setup(page, 'PS')
  const periods = [
    ['04', '10'],
    ['11', '17'],
  ]
  const ids: string[] = []
  for (const [from, to] of periods) {
    const item = await call<{ id: string }>('/sprints', 'POST', {
      name: 'Неделя ' + from,
      board_id: project.board_id,
      starts_at: '2027-01-' + from + 'T09:00:00Z',
      ends_at: '2027-01-' + to + 'T18:00:00Z',
    })
    ids.push(item.id)
  }
  await page.goto('/t/north/plans')
  await btn(page, 'Создать план').click()
  await form.getByLabel('Название плана').fill(input.name)
  await form.getByLabel('С даты').fill(input.start_date)
  await form.getByLabel('По дату').fill(input.end_date)
  await form.getByLabel('Часовой пояс').fill('UTC')
  await form.getByLabel('Источник данных').selectOption(project.id)
  await btn(form, 'Добавить источник').click()
  await form.getByLabel('Вид источника').selectOption('BOARD')
  await form.getByLabel('Источник данных').selectOption(project.board_id)
  await btn(form, 'Добавить источник').click()
  const response = await action(page, btn(form, 'Создать'), 'POST', '/plans', 201)
  const created = (await response.json()) as Plan
  const path = '/plans/' + created.id
  await expect(page).toHaveURL((url) => url.pathname === '/t/north' + path)
  await expect(page.getByRole('heading', { name: input.name })).toBeVisible()
  const initial = await call<Plan>(path)
  const id = initial.scenarios[0]!.id
  const read = () => call<Scenario>('/scenarios/' + id)
  expect((await read()).issues).toHaveLength(3)
  await btn(page, 'Доска программы').click()
  for (const sprint of ids) {
    await btn(page, 'Добавить период').click()
    await form.getByRole('combobox', { name: 'Команда', exact: true }).selectOption(team.id)
    await form.getByRole('combobox', { name: 'Спринт' }).selectOption(sprint)
    await form.getByLabel('Лимит ёмкости').fill('10')
    await btn(form, 'Сохранить').click()
    await expect(form).toHaveCount(0)
  }
  async function schedule() {
    await btn(page, 'Автопланирование').click()
    await btn(form, 'Рассчитать').click()
    await expect(form).toHaveCount(0)
  }
  await schedule()
  const scheduled = await read()
  expect(scheduled.loads[0]?.issue_ids.sort()).toEqual([a.id, c.id].sort())
  expect(scheduled.loads[1]?.issue_ids).toEqual([b.id])
  await schedule()
  expect((await read()).loads).toEqual(scheduled.loads)
  await expect(page.getByText('100%', { exact: true }).first()).toBeVisible()
  await page.locator('.plan-program').scrollIntoViewIfNeeded()
  await capture(page, 'program-board')
  await btn(page, 'Новый сценарий').click()
  await form.getByLabel('Название сценария').fill('Без изменений')
  await form.getByLabel('Основа сценария').selectOption('')
  await btn(form, 'Создать').click()
  await expect(form).toHaveCount(0)
  const variant = (await call<Plan>(path)).scenarios.find((item) => item.id !== id)!
  const second = await call<Plan>('/plans', 'POST', { ...input, name: 'Базовый план ' + project.key })
  await page.getByRole('combobox', { name: 'Сценарий', exact: true }).selectOption(id)
  await btn(page, 'Сравнение').click()
  await page.getByLabel('Сравнить с').selectOption(variant.id)
  await expect(page.locator('.plan-differences')).toContainText(a.key)
  await page.getByLabel('Сравнить с').selectOption(second.scenarios[0]!.id)
  await expect(page.locator('.plan-differences')).toContainText(second.name)
  await btn(page, 'Шкала времени').click()
  await expect(page.locator('.plan-timeline .plan-dates time[datetime="2027-01-04"]').first()).toHaveText(
    /4\s+янв.*2027/,
  )
  await page.locator('.plan-timeline').scrollIntoViewIfNeeded()
  await capture(page, 'plan-timeline')
  async function pick() {
    await btn(page, 'Применить к задачам').click()
    await form.getByLabel('Применить · ' + a.key).check()
    await form.getByLabel('Применить · ' + c.key).check()
    await form.getByLabel(/Подтверждаю запись/).check()
  }
  await pick()
  expect((await issue(a.id)).start_date).toBeNull()
  await call('/issues/' + c.id, 'PATCH', { summary: 'Проверить заново' }, c.version)
  await btn(form, 'Применить изменения').click()
  await expect(form.getByRole('alert')).toBeVisible()
  expect((await issue(a.id)).start_date).toBeNull()
  await btn(form, 'Обновить сценарий').click()
  await expect(page.getByText('Данные изменились', { exact: true }).first()).toBeVisible()
  await schedule()
  await pick()
  await btn(form, 'Применить изменения').click()
  await expect(form).toHaveCount(0)
  expect((await issue(a.id)).start_date).toBe('2027-01-04')
  expect((await issue(c.id)).due_date).toBe('2027-01-10')
  expect((await issue(b.id)).start_date).toBeNull()
})

test('P3-05 AC-P3-02: недельная загрузка, предварительная проверка и атомарная замена CSV', async ({
  page,
}) => {
  test.setTimeout(90000)
  const { create, call, me, a, form } = await setup(page, 'PA')
  const { route } = await create()
  await btn(page, 'Занятость').click()
  await btn(page, 'Изменить назначения').click()
  for (const [kind, unit, amount] of [
    ['WORK', 'percent', '75'],
    ['LEAVE', 'days', '2'],
  ] as const) {
    await form.getByLabel('Сотрудник').selectOption(me.user.id)
    await form.getByLabel('Понедельник').fill('2027-01-04')
    await form.getByLabel('Вид назначения').selectOption(kind)
    if (kind === 'WORK') await form.getByRole('combobox', { name: 'Задача', exact: true }).selectOption(a.id)
    await form.getByLabel('Измерять в').selectOption(unit)
    await form.getByLabel('Объём').fill(amount)
    await btn(form, 'Добавить строку').click()
  }
  await btn(form, 'Проверить назначения').click()
  const review = form.getByRole('region', { name: 'Изменения назначений' })
  await expect(review).toContainText('Добавится · 2')
  await expect(review).toContainText('115%')
  await expect(review).toContainText('Превышено 40 часов в неделю')
  await btn(form, 'Сохранить назначения').click()
  await expect(form).toHaveCount(0)
  await expect(page.getByText('115%', { exact: true })).toBeVisible()
  await expect(page.locator('.plan-people')).toContainText('46 ч')
  await btn(page, 'По работам').click()
  await expect(page.locator('.plan-people')).toContainText('46 ч')
  await capture(page, 'people-work')
  const saved = await call<Scenario>(route)
  expect(saved.allocations).toHaveLength(2)
  const csv = allocationHeader + '\n' + me.user.id + ',2027-01-04,,LEAVE,,,1'
  await btn(page, 'Импорт CSV').click()
  await form.getByLabel('Текст CSV').fill(csv + '\n' + me.user.id + ',2027-01-06,,LEAVE,,,2')
  await btn(form, 'Проверить CSV').click()
  await expect(form).toContainText('Строка 3')
  await expect(btn(form, 'Заменить назначения')).toHaveCount(0)
  expect((await call<Scenario>(route)).allocations).toEqual(saved.allocations)
  await form.getByLabel('Текст CSV').fill(csv)
  await btn(form, 'Проверить CSV').click()
  await expect(review).toContainText('Будет удалено · 2')
  await expect(review).toContainText('Добавится · 1')
  await expect(review).toContainText('46 ч')
  await expect(review).toContainText('8 ч')
  await expect(review).toContainText(a.key)
  await expect(btn(form, 'Заменить назначения')).toBeDisabled()
  await checkPage(page)
  await review.scrollIntoViewIfNeeded()
  await capture(page, 'allocation-review')
  await form.getByLabel(/Подтверждаю замену/).check()
  await btn(form, 'Заменить назначения').click()
  await expect(form).toHaveCount(0)
  expect((await call<Scenario>(route)).allocations).toHaveLength(1)
})

test('P3-01 P3-02 P3-05 AC-P3-03: цикл блокирует расчёт, общий выпуск сохраняет локальные даты', async ({
  page,
}) => {
  test.setTimeout(90000)
  const { create, call, target, a, b, issue, form, project } = await setup(page, 'PC')
  const link = async (source: string, peer: string) =>
    call(
      '/issues/' + source + '/links',
      'POST',
      { kind: 'BLOCKS', target_id: peer },
      (await issue(source)).version,
    )
  await link(a.id, b.id)
  await link(b.id, a.id)
  const release = await call<Release>(target + '/releases', 'POST', {
    name: 'Сборка 1.1',
    target_date: '2027-01-22',
  })
  const epic = await call<IssueDetail>(target + '/issues', 'POST', {
    type_id: project.types.find((item) => item.level === 1)!.id,
    summary: 'Большая работа',
  })
  const { route } = await create()
  await btn(page, 'Добавить инициативу').click()
  await form.getByLabel('Название инициативы').fill('Выход на рынок')
  await form.getByRole('combobox', { name: 'Проект', exact: true }).selectOption(project.id)
  await btn(form, 'Создать').click()
  await expect(form).toHaveCount(0)
  const first = await call<Scenario>(route)
  const initiative = first.initiatives.find((item) => item.name === 'Выход на рынок')!
  await btn(page, 'Изменить · ' + epic.key).click()
  await form.getByLabel('Инициатива').selectOption(initiative.id)
  await btn(form, 'Сохранить').click()
  await expect(form).toHaveCount(0)
  await expect(page.locator('.plan-timeline')).toContainText('Выход на рынок')
  const previous = await call<Scenario>(route)
  await btn(page, 'Автопланирование').click()
  await btn(form, 'Рассчитать').click()
  await expect(form.locator('.plan-cycle')).toContainText(a.key)
  await expect(form.locator('.plan-cycle')).toContainText(b.key)
  await btn(form, 'Отмена').click()
  expect((await call<Scenario>(route)).version).toBe(previous.version)
  await btn(page, 'Доска программы').click()
  await btn(page, 'Добавить общий выпуск').click()
  await form.getByLabel('Название выпуска').fill('Весенний пакет')
  await form.getByLabel('Плановая дата').fill('2027-02-24')
  await form.getByRole('checkbox', { name: /Сборка 1.1/ }).check()
  await btn(form, 'Сохранить').click()
  await expect(form).toHaveCount(0)
  await btn(page, 'Удалить · Весенний пакет').click()
  await btn(form, 'Удалить').click()
  await expect(form).toHaveCount(0)
  expect((await call<Scenario>(route)).releases).toHaveLength(0)
  expect((await call<ReleaseDetail>('/releases/' + release.id)).release.target_date).toBe('2027-01-22')
})

test('P3-05 B2-05 Q1-08: при замене CSV повторы учитываются по отдельности, ошибка чтения и конфликт сохраняют черновик', async ({
  page,
}) => {
  const { create, call, me, form, a } = await setup(page, 'PDL')
  const { route, plan } = await create()
  const day = '2027-01-04'
  const user = me.user.id
  const duplicate = { week_start: day, user_id: user, issue_id: a.id, kind: 'WORK', seconds: 7200 }
  const updated = await call<Scenario>(route, 'PATCH', { allocations: [duplicate, duplicate] }, 1)
  await page.reload()
  await btn(page, 'Занятость').click()
  await btn(page, 'Импорт CSV').click()
  const review = form.getByRole('region', { name: 'Изменения назначений' })
  const row = [user, day, a.id, 'WORK', '7200', '', ''].join(',')
  const identical = [allocationHeader, row, row].join('\n')
  const input = form.getByLabel('Текст CSV')
  const check = btn(form, 'Проверить CSV')
  const submit = btn(form, 'Заменить назначения')
  await input.fill(identical)
  await check.click()
  await expect(review).toContainText('Без изменений · 2')
  await expect(submit).toBeDisabled()
  const changed = [allocationHeader, row, [user, day, '', 'OTHER', '', '100', ''].join(',')].join('\n')
  await input.fill(changed)
  await check.click()
  await expect(review).toContainText(plan.name)
  await expect(review).toContainText('Без изменений · 1')
  await expect(review).toContainText('Будет удалено · 1')
  await expect(review).toContainText('Добавится · 1')
  await expect(review).toContainText('105%')
  await form.getByLabel(/Подтверждаю замену/).check()
  await form
    .getByLabel('Файл CSV')
    .setInputFiles({ name: 'invalid.csv', mimeType: 'text/csv', buffer: Buffer.from([255, 254, 255]) })
  await expect(form.getByRole('alert')).toContainText('Не удалось прочитать файл')
  await expect(input).toHaveValue(changed)
  await expect(submit).toHaveCount(0)
  await check.click()
  await expect(form.getByLabel(/Подтверждаю замену/)).not.toBeChecked()
  await form.getByLabel(/Подтверждаю замену/).check()
  const latest = await call<Scenario>(route, 'PATCH', { allocations: [duplicate] }, updated.version)
  await submit.click()
  await expect(form.getByRole('alert')).toBeVisible()
  await expect(input).toHaveValue(changed)
  await expect(submit).toBeDisabled()
  const persisted = await call<Scenario>(route)
  expect(persisted.allocations).toEqual(latest.allocations)
  expect(persisted.version).toBe(latest.version)
  const refresh = btn(form, 'Сверить с новой версией')
  await refresh.focus()
  await page.keyboard.press('Enter')
  await expect(review).toContainText('Версия ' + latest.version)
  await expect(review).toContainText('Будет удалено · 0')
  await expect(review).toContainText('Добавится · 1')
  await expect(input).toHaveValue(changed)
  await expect(form.getByLabel(/Подтверждаю замену/)).not.toBeChecked()
  await expect(submit).toBeDisabled()
  await checkPage(page)
  await form.getByLabel(/Подтверждаю замену/).check()
  await submit.click()
  await expect(form).toHaveCount(0)
  const confirmed = await call<Scenario>(route)
  expect(confirmed.version).toBe(latest.version + 1)
  expect(confirmed.allocations).toHaveLength(2)
  expect(confirmed.people[0]?.seconds).toBe(151200)
})

test('P3-05 B2-05 A3-04: фоновая ошибка не закрывает импорт, повтор после потери ответа не дублирует замену', async ({
  page,
}) => {
  const { create, call, me, form } = await setup(page, 'PDR')
  const { route } = await create()
  await btn(page, 'Занятость').click()
  await btn(page, 'Импорт CSV').click()
  const input = form.getByLabel('Текст CSV')
  const csv = allocationHeader + '\n' + me.user.id + ',2027-01-04,,LEAVE,,,1'
  await input.fill(csv)
  let interrupted = 0
  await page.route(
    '**' + route,
    (r) => {
      interrupted++
      return r.abort('failed')
    },
    { times: 1 },
  )
  await page.clock.setFixedTime(new Date(Date.now() + 60000))
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect.poll(() => interrupted).toBe(1)
  await expect(page.locator('main .problem')).toBeVisible()
  await expect(input).toHaveValue(csv)
  const check = btn(form, 'Проверить CSV')
  const submit = btn(form, 'Заменить назначения')
  const path = '**' + route + '/allocations/import'
  await page.route(path, (r) => r.abort('failed'), { times: 1 })
  await check.click()
  const alert = form.getByRole('alert')
  await expect(alert).toBeVisible()
  await expect(alert).not.toHaveText('')
  await expect(input).toHaveValue(csv)
  await btn(form, 'Повторить').click()
  await form.getByLabel(/Подтверждаю замену/).check()
  const keys: string[] = []
  await page.route(path, async (r) => {
    keys.push(r.request().headers()['idempotency-key']!)
    if (keys.length > 1) return r.continue()
    const response = await r.fetch()
    expect(response.ok()).toBe(true)
    return r.abort('failed')
  })
  await submit.click()
  await expect(alert).toBeVisible()
  await expect(alert).not.toHaveText('')
  await expect(input).toHaveValue(csv)
  await submit.click()
  await expect(form).toHaveCount(0)
  expect(keys[0]).toBeTruthy()
  expect(keys).toEqual([keys[0], keys[0]])
  const latest = await call<Scenario>(route)
  expect(latest.version).toBe(2)
  expect(latest.allocations).toHaveLength(1)
  await expect(page.locator('.plan-people')).toContainText('8 ч')
  await expect(page.locator('main .problem')).toHaveCount(0)
  await btn(page, 'Импорт CSV').click()
  await input.fill(csv)
  await page.route(
    '**' + route,
    (r) => r.fulfill({ status: 403, json: { code: 'FORBIDDEN', status: 403 } }),
    { times: 1 },
  )
  await page.clock.setFixedTime(new Date(Date.now() + 120000))
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('main .problem')).toBeVisible()
  await expect(form).toHaveCount(0)
  await expect(page.locator('.plan-people')).toHaveCount(0)
  await page.route('**' + route, (r) => r.abort('failed'))
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(page.locator('main .problem').first()).toContainText('Не удалось связаться')
  await expect(page.locator('.plan-people')).toHaveCount(0)
  await page.unroute('**' + route)
  const restored = page.waitForResponse((r) => r.url().endsWith(route))
  await btn(page, 'Повторить').click()
  expect((await restored).status()).toBe(200)
  await expect(page.locator('.plan-people')).toContainText('8 ч')
  await expect(form).toHaveCount(0)
})

test('P3-02 P3-03 AC-P3-03 B2-05 Q1-08: проверка частичной публикации находит пропущенного предшественника без записи', async ({
  page,
}) => {
  const { a, b, c, call, create, form, issue } = await setup(page, 'PVE')
  await call('/issues/' + a.id + '/links', 'POST', { kind: 'BLOCKS', target_id: b.id }, a.version)
  const { route } = await create()
  const proposed = await call<Scenario>(
    route,
    'PATCH',
    {
      changes: [
        { issue_id: a.id, start_date: '2027-01-04', due_date: '2027-01-10' },
        { issue_id: b.id, start_date: '2027-01-11', due_date: '2027-01-17' },
        { issue_id: c.id, start_date: '2027-01-11', due_date: '2027-01-17' },
      ],
    },
    1,
  )
  await page.reload()
  await btn(page, 'Применить к задачам').click()
  const pick = (key: string) => form.getByLabel('Применить · ' + key, { exact: true })
  await pick(b.key).check()
  const check = btn(form, 'Проверить выбранные')
  await expect(check).toBeVisible()
  await check.click()
  const problems = form.getByRole('alert')
  await expect(problems).toContainText(b.key)
  await expect(problems).toContainText(a.key)
  await expect(problems).not.toContainText(a.id)
  await expect(problems).not.toContainText(b.id)
  await expect(problems).not.toContainText(c.key)
  const add = btn(form, 'Добавить к выбору · ' + a.key)
  await add.focus()
  await checkPage(page)
  await capture(page, 'plan-apply-conflict')
  await page.keyboard.press('Enter')
  await expect(pick(a.key)).toBeChecked()
  await expect(problems).toHaveCount(0)
  await btn(form, 'Только выбранные').click()
  await expect(pick(c.key)).toHaveCount(0)
  await check.click()
  const ready = form.getByRole('status').filter({ hasText: 'Проверено задач' })
  await expect(ready).toContainText('Проверено задач · 2')
  await expect(ready).toContainText('Изменятся даты · 2')
  await expect(ready).toContainText('Изменятся инициативы · 0')
  expect((await issue(a.id)).start_date).toBeNull()
  expect((await issue(b.id)).start_date).toBeNull()
  expect((await call<Scenario>(route)).version).toBe(proposed.version)
  const confirm = form.getByLabel(/Подтверждаю запись/)
  await confirm.check()
  await pick(a.key).focus()
  await page.keyboard.press('Space')
  await expect(pick(a.key)).toHaveCount(0)
  await expect(pick(b.key)).toBeFocused()
  await expect(ready).toHaveCount(0)
  await expect(confirm).not.toBeChecked()
  await btn(form, 'Только выбранные').click()
  await pick(a.key).check()
  await check.click()
  await expect(ready).toBeVisible()
  await confirm.check()
  await btn(form, 'Применить изменения').click()
  await expect(form).toHaveCount(0)
  expect((await issue(a.id)).due_date).toBe('2027-01-10')
  expect((await issue(b.id)).start_date).toBe('2027-01-11')
  expect((await issue(c.id)).start_date).toBeNull()
})
