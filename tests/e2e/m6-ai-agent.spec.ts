import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import type { Member, IssueDetail } from '../../packages/contracts/src/types.js'
import type { AiSession } from '../../packages/contracts/src/ai-model.js'
import { configure, setup, btn, generate, openMode, action, home } from './m6-ai-helpers.js'
import { signIn, origin } from './m1-api.js'
import { capture } from './m3-analytics-helpers.js'

test('X4-01 X4-02 X4-03 X4-04 AC-Q2-08: доступ к одной из двух задач отозван перед применением, отключение и ручная работа', async ({
  page,
  browser,
}) => {
  test.setTimeout(100000)
  const { call, me, project, create } = await setup(page, 'AIA')
  const scope = '/projects/' + project.id
  const users = await call<{ data: Member[] }>('/members?limit=100')
  const ivan = users.data.find((u) => u.email === 'ivan@north.test')!
  await call(
    scope + '/members',
    'PUT',
    {
      members: [
        { user_id: me.user.id, role: 'project_admin' },
        { user_id: ivan.user_id, role: 'member' },
      ],
    },
    project.version,
  )
  const level = await call<{ id: string }>(scope + '/security-levels', 'POST', {
    name: 'Руководство',
    members: [{ role: 'project_admin' }],
  })
  const first = await create('Открытый заказ'),
    second = await create('Заказ закрытого отдела')
  await configure(call, project.id)
  const reader = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    await reader.bringToFront()
    const access = await signIn(reader, 'ivan@north.test')
    await openMode(reader, project.id, 'Агент')
    await reader.getByLabel('Цель', { exact: true }).fill('Уточни названия')
    for (const issue of [first, second])
      await reader.getByRole('checkbox', { name: issue.key + ' · ' + issue.summary, exact: true }).check()
    await reader.getByRole('checkbox', { name: 'Изменить поля', exact: true }).check()
    await reader.getByLabel('Максимум действий').fill('2')
    await generate(reader)
    const cards = reader.locator('.ai-proposal')
    await expect(cards).toHaveCount(2)
    await expect(reader.getByRole('heading', { name: 'Журнал действий' })).toBeVisible()
    for (const i of [1, 2]) await reader.getByRole('checkbox', { name: 'Выбрать предложение ' + i }).check()
    const apply = btn(reader, 'Подтвердить выбранное · 2')
    await expect(apply).toBeEnabled()
    await capture(reader, 'ai-agent-review')
    const path = '/ai/sessions/' + new URL(reader.url()).pathname.split('/').at(-1)
    const session = await access.call<AiSession>(path)
    const review = session.review!
    expect(review.diff).toHaveLength(2)
    await call('/issues/' + second.id, 'PATCH', { security_level_id: level.id }, second.version)
    const blocked = await reader.request.post(access.root + path + '/apply', {
      headers: {
        Origin: origin,
        'X-CSRF-Token': access.me.csrf_token,
        'Idempotency-Key': randomUUID(),
        'If-Match': '"' + session.version + '"',
      },
      data: { digest: review.digest, selected_action_ids: review.diff.map((d) => d.id) },
    })
    expect(blocked.status()).toBe(404)
    await expect(cards).toHaveCount(0, { timeout: 18000 })
    await expect(reader.locator('body')).not.toContainText(second.summary)
    await expect(reader.locator('body')).not.toContainText(second.key)
    await expect(apply).toHaveCount(0)
    expect((await access.call<AiSession>(path)).review).toBeNull()
    for (const original of [first, second])
      expect((await call<IssueDetail>('/issues/' + original.id)).summary).toBe(original.summary)
    await configure(call)
    await reader.goto(home)
    await expect(reader.getByRole('heading', { name: 'Помощник выключен' })).toBeVisible()
    await reader.getByRole('link', { name: 'Ручной поиск' }).click()
    await expect(reader).toHaveURL(/\/search/)
    await reader.goto('/t/north/i/' + first.key)
    await btn(reader, 'Изменить задачу').click()
    const form = reader.getByRole('dialog', { name: 'Изменить задачу' })
    await expect(btn(form, 'Обработать фрагмент')).toHaveCount(0)
    await form.getByLabel('Название', { exact: true }).fill('Исправлено вручную')
    await action(reader, btn(form, 'Сохранить'), 'PATCH', '/issues/' + first.id)
    await expect(form).toHaveCount(0)
    expect((await call<IssueDetail>('/issues/' + first.id)).summary).toBe('Исправлено вручную')
  } finally {
    await reader.close()
  }
})

test('X4-03 X4-04: в журнале сохраняется результат выбранной правки и отмена второй сессии', async ({
  page,
}) => {
  test.setTimeout(85000)
  const { call, project, create } = await setup(page, 'AIW')
  await configure(call, project.id)
  const issue = await create('Проверить запись')
  for (const save of [false, true]) {
    await openMode(page, project.id, 'Агент')
    await page.getByLabel('Цель', { exact: true }).fill('Уточни название')
    await page.getByRole('checkbox', { name: new RegExp(issue.key + ' ·') }).check()
    await page.getByRole('checkbox', { name: 'Изменить поля', exact: true }).check()
    await generate(page)
    if (save) {
      await page.getByRole('checkbox', { name: 'Выбрать предложение 1' }).check()
      await action(page, btn(page, 'Подтвердить выбранное · 1'), 'POST', '/apply')
      await expect(page.getByRole('heading', { name: 'Результат' })).toBeVisible()
      await expect(page.getByRole('link', { name: issue.key, exact: true })).toBeVisible()
    } else {
      await action(page, btn(page, 'Отменить сессию'), 'POST', '/cancel')
      await expect(page.getByText('Предложения удалены. Изменений нет.')).toBeVisible()
    }
    expect((await call<IssueDetail>('/issues/' + issue.id)).summary).toBe(
      save ? 'Уточнить заказ 1' : issue.summary,
    )
  }
})
