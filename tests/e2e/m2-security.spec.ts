import { expect, test } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { origin, signIn } from './m1-api.js'

test('B1-04 B1-05 AC-B1-02 группы, уровень доступа и отзыв открытой карточки без перезагрузки', async ({
  page,
  browser,
}) => {
  const { call } = await signIn(page)
  const key = test.info().project.name === 'mobile' ? 'VISM' : 'VISD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Отдел договоров ' + key,
    template: 'STANDARD',
    kind: 'BUSINESS',
  })
  const other = await browser.newPage({ baseURL: origin, viewport: page.viewportSize(), locale: 'ru-RU' })
  try {
    const { me } = await signIn(other, 'ivan@north.test')
    await call(
      '/projects/' + project.id + '/members',
      'PUT',
      {
        members: [
          { user_id: project.members[0]!.id, role: 'project_admin' },
          { user_id: me.user.id, role: 'member' },
        ],
      },
      project.version,
    )
    const groups = '/t/north/admin/groups'
    const groupName = 'Юристы ' + key
    const levelName = 'Проекты договоров'
    await page.goto(groups)
    await page.getByRole('button', { name: 'Создать группу' }).click()
    const form = page.getByRole('dialog')
    await form.getByLabel('Название группы').fill(groupName)
    await form.getByRole('checkbox', { name: 'Иван', exact: true }).check()
    await form.getByRole('button', { name: 'Создать', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Изменить · ' + groupName })).toBeVisible()
    await page.goto('/t/north/p/' + key + '/settings')
    await page.getByRole('button', { name: 'Добавить уровень' }).click()
    await form.getByLabel('Название уровня').fill(levelName)
    await form.getByRole('checkbox', { name: 'Администратор проекта', exact: true }).check()
    await form.getByRole('checkbox', { name: groupName, exact: true }).check()
    await form.getByRole('button', { name: 'Создать', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Изменить · ' + levelName })).toBeVisible()
    const issue = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
      type_id: project.types.find((t) => t.level === 0)!.id,
      summary: 'Условия договора ' + key,
    })
    const path = '/t/north/i/' + issue.key
    await page.goto(path)
    await page.getByRole('button', { name: 'Изменить задачу', exact: true }).click()
    await form.getByLabel('Видимость задачи').selectOption({ label: levelName })
    await form.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(page.locator('.issue-facts')).toContainText(levelName)
    await other.goto(path)
    const title = other.getByRole('heading', { name: issue.summary })
    await expect(title).toBeVisible()
    await expect(other.locator('.issue-facts')).toContainText(levelName)
    await page.goto(groups)
    await page.getByRole('button', { name: 'Изменить · ' + groupName }).click()
    await form.getByRole('checkbox', { name: 'Иван', exact: true }).uncheck()
    await form.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await expect(form).toHaveCount(0)
    await expect(other.getByText('Страница не найдена или доступ к ней закрыт.')).toBeVisible({
      timeout: 15000,
    })
    await expect(title).toHaveCount(0)
    await expect(other.getByText(levelName)).toHaveCount(0)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(1)
  } finally {
    await other.close()
  }
})
