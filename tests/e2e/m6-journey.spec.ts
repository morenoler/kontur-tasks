import { test, expect } from '@playwright/test'
import type { Member, IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { Page as Result } from '../../packages/contracts/src/client.js'
import type { FeedbackReceipt, FeedbackSource } from '../../packages/contracts/src/feedback.js'
import type { Idea } from '../../packages/contracts/src/ideas.js'
import { signIn } from './m1-api.js'
import { btn, capture } from './m3-analytics-helpers.js'
import { action, field, product, stage } from './m6-discovery-helpers.js'

test('AC-Q2-07 AC-S4-02 AC-S4-03 S4-05: закрытый отзыв, цитата, сигнал, идея, эпик и прямая задача, независимый замер', async ({
  page,
  browser,
}) => {
  test.setTimeout(128000)
  const f = await product(page, 'CSG')
  const people = await f.call<Result<Member>>('/members')
  const ivan = people.data.find((p) => p.email === 'ivan@north.test')!
  await f.call(
    f.base + '/members',
    'PUT',
    {
      members: [
        { user_id: f.me.user.id, role: 'project_admin' },
        { user_id: ivan.user_id, role: 'viewer' },
      ],
    },
    f.project.version,
  )
  const feedback = f.base + '/feedback'
  const source = await f.call<FeedbackSource>(feedback + '/sources', 'POST', {
    owner_id: f.me.user.id,
    name: 'Исследование',
  })
  const item = await f.call<FeedbackReceipt>(feedback + '/items', 'POST', {
    source_id: source.id,
    external_key: 'A102',
    customer_id: 'guest1',
    author: 'Юлия Романова',
    organization_id: 'org1',
    organization: 'Полярная ласточка',
    occurred_at: '2026-10-05T11:30:00+03:00',
    body: '📦 Доставка вовремя. Нужно дважды вводить адрес.',
    readers: [],
  })
  const dialog = page.getByRole('dialog')
  await page.goto(f.path + '/feedback?item=' + item.id)
  await btn(dialog, 'Создать сигнал').click()
  await field(dialog, 'Название сигнала').fill('Отзыв о форме доставки')
  await field(dialog, 'Начало').fill('2')
  await field(dialog, 'Конец').fill('18')
  await expect(dialog.locator('blockquote')).toHaveText('Доставка вовремя')
  await btn(dialog, 'Добавить фрагмент').click()
  await expect(btn(dialog, 'Добавить фрагмент')).toBeDisabled()
  await capture(page, 'feedback-compose')
  const response = await action(page, btn(dialog, 'Создать сигнал'), 'POST', '/feedback/signals', 201)
  const signal = (await response.json()) as FeedbackReceipt
  await expect(dialog.getByRole('heading', { name: 'Отзыв о форме доставки' })).toBeVisible()
  await capture(page, 'feedback-signal')
  await btn(dialog, 'Создать идею из сигнала').click()
  for (const [label, value] of [
    ['Название идеи', 'Адресная книга'],
    ['Проблема', 'Сложный ввод адреса'],
    ['Гипотеза', 'Сохраним введённые данные'],
    ['Ожидаемый эффект', 'Меньше отказов'],
    ['Критерий измерения', 'Время заказа'],
    ['Целевое значение', '90'],
  ] as const)
    await field(dialog, label).fill(value)
  const idea = (await (
    await action(page, btn(dialog, 'Создать идею'), 'POST', '/feedback/signals/' + signal.id + '/ideas', 201)
  ).json()) as Idea
  const root = '/ideas/' + idea.id
  await expect(page).toHaveURL(new RegExp('/list\\?idea=' + idea.id))
  await btn(dialog, 'Отзывы и сигналы').click()
  await btn(dialog, 'Отзыв о форме доставки').click()
  await expect(dialog.locator('blockquote')).toHaveText('Доставка вовремя')
  await capture(page, 'feedback-idea')
  const task = (code: string, summary: string, points: number | null, parent_id?: string) =>
    f.call<IssueDetail>(f.base + '/issues', 'POST', {
      type_id: f.project.types.find((t) => t.code === code)!.id,
      summary,
      points,
      parent_id,
    })
  const epic = await task('EPIC', 'Адреса', null)
  const first = await task('TASK', 'Сохранить', 3, epic.id)
  await task('STORY', 'Заполнить', 5, epic.id)
  await btn(dialog, 'Суть идеи').click()
  await stage(page, dialog, idea.id, 'EVALUATING')
  await stage(page, dialog, idea.id, 'SELECTED')
  await btn(dialog, 'Реализация').click()
  for (const issue of [epic, first]) {
    await field(dialog, 'Ключ задачи').fill(issue.key)
    await action(page, btn(dialog, 'Связать'), 'POST', root + '/deliveries', 201)
    await expect(dialog.getByRole('link', { name: new RegExp(issue.key) })).toBeVisible()
  }
  await btn(dialog, 'Суть идеи').click()
  await stage(page, dialog, idea.id, 'DELIVERING')
  async function move(issue: IssueDetail, code: string) {
    const path = '/issues/' + issue.id + '/transitions'
    const list = await f.call<{ data: Transition[] }>(path)
    const target = list.data.find((row) => row.to_status.code === code)!
    return f.call<IssueDetail>(
      path,
      'POST',
      { transition_id: target.id, fields: { resolution_id: target.fields.resolution_id?.options[0]?.id } },
      issue.version,
    )
  }
  const done = await move(await move(first, 'DOING'), 'DONE')
  await page.reload()
  await btn(dialog, 'Реализация').click()
  await expect(dialog.locator('.idea-gauge')).toContainText('50%')
  await field(dialog, 'Расчёт прогресса').selectOption('POINTS')
  await expect(dialog.locator('.idea-gauge')).toContainText('37,5%')
  await capture(page, 'feedback-progress')
  await btn(dialog, 'Суть идеи').click()
  expect((await f.call<Idea>(root)).actual).toBeNull()
  await field(dialog, 'Следующий этап').selectOption('MEASURED')
  await field(dialog, 'Фактическое значение').fill('87')
  await field(dialog, 'Дата проверки').fill('2026-12-08T17:00')
  await action(page, btn(dialog, 'Сменить этап'), 'PATCH', root)
  await expect(dialog.getByText('87', { exact: true })).toBeVisible()
  await move(done, 'TODO')
  const other = await browser.newPage({
    baseURL: test.info().project.use.baseURL,
    viewport: page.viewportSize(),
  })
  try {
    const who = await signIn(other, 'ivan@north.test')
    await other.goto(f.path + '/list?idea=' + idea.id)
    const otherCard = other.getByRole('dialog')
    await expect(otherCard.getByText('87', { exact: true })).toBeVisible()
    await btn(otherCard, 'Реализация').click()
    await expect(otherCard.locator('.idea-gauge')).toContainText('0%')
    await btn(otherCard, 'Отзывы и сигналы').click()
    await expect(otherCard).toContainText('Нет доступных сигналов')
    await expect(other.locator('body')).not.toContainText(/Романова|Полярная|Доставка вовремя|Отзыв о форме/)
    expect((await other.request.get(who.root + '/feedback/signals/' + signal.id)).status()).toBe(404)
    await capture(other, 'feedback-protected')
  } finally {
    await other.close()
  }
})
