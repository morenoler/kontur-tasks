import { test, expect } from '@playwright/test'
import { origin, signIn } from './m1-api.js'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'

test('B1-05 W2-01 A3-06 заметка и ограниченный ответ исчезают после отзыва отдельного права', async ({
  page,
  browser,
}) => {
  const { call, me } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'NOTEM' : 'NOTED'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Заказы ' + key,
    template: 'STANDARD',
    kind: 'SOFTWARE',
  })
  const peer = await browser.newPage({ baseURL: origin, locale: 'ru-RU', viewport: page.viewportSize() })
  try {
    const { me: collaborator } = await signIn(peer, 'ivan@north.test')
    const base = '/projects/' + project.id
    await call(
      base + '/members',
      'PUT',
      {
        members: [
          { role: 'project_admin', user_id: me.user.id },
          { role: 'member', user_id: collaborator.user.id },
        ],
      },
      project.version,
    )
    const allow = (user_id: string) => ({ subject: { user_id }, action: 'comment.internal', effect: 'ALLOW' })
    const update = (version: number, users: string[]) =>
      call(base + '/permission-scheme', 'PUT', { bindings: [], grants: users.map(allow) }, version)
    await update(1, [me.user.id, collaborator.user.id])
    const issue = await call<IssueDetail>(base + '/issues', 'POST', {
      type_id: project.types[0]!.id,
      summary: 'Согласование условий',
    })
    const path = '/t/north/i/' + issue.key
    await Promise.all([page.goto(path), peer.goto(path)])
    const restricted = 'Внутренняя оценка скидки'
    const internal = page.getByRole('checkbox', { name: 'Внутренний' })
    await page.bringToFront()
    await expect(internal).not.toBeChecked()
    await internal.press('Space')
    await expect(internal).toBeChecked()
    await expect(page.locator('.composer .warning')).toContainText('Только для участников')
    const input = page.getByRole('textbox', { name: 'Комментарий', exact: true })
    await input.fill(restricted)
    await page.getByRole('button', { name: 'Отправить' }).click()
    const thread = peer.locator('.thread').filter({ hasText: restricted })
    await expect(thread).toBeVisible()
    await peer.bringToFront()
    await thread.getByRole('button', { name: 'Ответить' }).click()
    await expect(thread.getByRole('checkbox')).toHaveCount(0)
    await expect(thread.locator('.composer .warning')).toBeVisible()
    await thread.getByRole('textbox').fill('Договор готовы подписать')
    await thread.locator('.composer').getByRole('button', { name: 'Ответить' }).click()
    await expect(page.locator('.thread-replies .comment.internal')).toContainText('Договор готовы подписать')
    await page.bringToFront()
    await expect(internal).toBeChecked()
    await internal.press('Space')
    await expect(internal).not.toBeChecked()
    await input.fill('Общая информация')
    await page.getByRole('button', { name: 'Отправить' }).click()
    await expect(peer.getByText('Общая информация', { exact: true })).toBeVisible()
    await update(2, [me.user.id])
    await expect(peer.getByRole('checkbox', { name: 'Внутренний' })).toHaveCount(0, { timeout: 15000 })
    await expect(peer.getByText('Общая информация', { exact: true })).toBeVisible()
    await expect(peer.getByText(restricted)).toHaveCount(0)
    await expect(peer.getByText('Договор готовы подписать')).toHaveCount(0)
    await expect(page.getByText(restricted)).toBeVisible()
  } finally {
    await peer.close()
  }
})
