import { test, expect, type Locator, type Page } from '@playwright/test'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
async function setup(page: Page, code: string) {
  const session = await signIn(page)
  const key = code + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await session.call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Работы ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const project = '/projects/' + p.id
  const bug = p.types.find((t) => t.code === 'BUG')!.id
  const task = p.types.find((t) => t.code === 'TASK')!.id
  const sub = p.types.find((t) => t.level === -1)!.id
  const create = (summary: string, extra = {}) =>
    session.call<IssueDetail>(project + '/issues', 'POST', {
      summary,
      type_id: bug,
      description: 'Описание задачи',
      ...extra,
    })
  const open = async (issue: IssueDetail) => {
    await page.goto('/t/north/i/' + issue.key)
    await button(page, 'Изменить тип').click({ timeout: 4800 })
    return page.getByRole('dialog', { name: 'Изменить тип задачи', exact: true })
  }
  return { ...session, p, project, bug, task, sub, create, open }
}
test('W1-05: смена типа, обязательный родитель, предпросмотр доступа и возврат к задаче с тем же ключом', async ({
  page,
}) => {
  const { project, create, sub, task, open, call } = await setup(page, 'CONV')
  const level = await call<{ id: string }>(project + '/security-levels', 'POST', {
    name: 'Только руководители',
    members: [{ role: 'project_admin' }],
  })
  const parent = await create('Согласовать проект', { security_level_id: level.id })
  const issue = await create('Проверка реквизитов')
  const dialog = await open(issue)
  await dialog.getByLabel('Новый тип').selectOption(sub)
  await button(dialog, 'Проверить изменения').click()
  await expect(dialog.getByRole('alert')).toContainText('родител')
  await dialog.getByLabel('Ключ родительской задачи').fill(parent.key)
  await expect(dialog).toContainText(parent.summary)
  await button(dialog, 'Проверить изменения').click()
  const plan = dialog.getByRole('region', { name: 'Предпросмотр преобразования' })
  await expect(plan).toContainText('Изменится доступ')
  await page.screenshot({ path: test.info().outputPath('convert.png'), fullPage: true })
  expect((await call<IssueDetail>('/issues/' + issue.id)).version).toBe(1)
  await button(dialog, 'Подтвердить преобразование').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.issue-subhead')).toContainText(parent.key)
  await button(page, 'Изменить тип').click()
  await dialog.getByLabel('Новый тип').selectOption(task)
  await button(dialog, 'Проверить изменения').click()
  await expect(plan).toContainText('Сохранится текущий уровень доступа')
  await button(dialog, 'Подтвердить преобразование').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
  const latest = await call<IssueDetail>('/issues/' + issue.id)
  expect([
    latest.key,
    latest.type_id,
    latest.security_level_id,
    latest.parent_id,
    latest.description,
  ]).toEqual([issue.key, task, level.id, null, issue.description])
})
test('W1-05 B3-05: обязательные поля нового типа и предупреждение о скрываемых значениях', async ({
  page,
}) => {
  const { project, create, bug, task, open, call } = await setup(page, 'CFLD')
  const add = (type_id: string, name: string) =>
    call<{ id: string }>(project + '/fields', 'POST', {
      name,
      kind: 'TEXT',
      options: [],
      read_roles: ['project_admin', 'member'],
      write_roles: ['project_admin', 'member'],
      contexts: [
        {
          project_id: null,
          type_id,
          default_value: null,
          screens: ['CREATE', 'VIEW'].map((operation, position) => ({
            operation,
            position,
            required: operation === 'CREATE',
          })),
        },
      ],
    })
  const old = await add(bug, 'Причина сбоя')
  await add(task, 'Критерии проверки')
  const issue = await create('Проверка кассы', { custom_fields: { [old.id]: 'Ошибка связи' } })
  const dialog = await open(issue)
  await dialog.getByLabel('Новый тип').selectOption(task)
  const field = dialog.getByLabel(/Критерии проверки/)
  await expect(field).toBeVisible()
  await button(dialog, 'Проверить изменения').click()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await field.fill('Чек печатается один раз')
  await button(dialog, 'Проверить изменения').click()
  await expect(dialog.getByRole('region', { name: 'Предпросмотр преобразования' })).toContainText(
    'Причина сбоя',
  )
  await button(dialog, 'Назад к полям').click()
  await expect(field).toHaveValue('Чек печатается один раз')
  await button(dialog, 'Проверить изменения').click()
  await button(dialog, 'Подтвердить преобразование').click()
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.issue-facts')).toContainText('Чек печатается один раз')
  await expect(page.locator('.issue-facts')).not.toContainText('Ошибка связи')
})

test('W1-05 P2-01: размещение в спринте подтверждается отдельно при преобразовании', async ({ page }) => {
  const { p, create, sub, task, open, call } = await setup(page, 'SCO')
  const parent = await create('Документация')
  const child = await create('Проверка терминов', { type_id: sub, parent_id: parent.id })
  const board = await call<{ id: string }>('/boards', 'POST', {
    kind: 'SCRUM',
    name: 'Работа',
    project_id: p.id,
    columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((name) => ({
      name,
      status_ids: p.statuses.filter((s) => s.category === name).map((s) => s.id),
    })),
  })
  const sprint = await call<{ id: string }>('/sprints', 'POST', { board_id: board.id, name: 'Документы' })
  const url = '/sprints/' + sprint.id
  await call(url + '/members', 'PUT', { add_ids: [parent.id] }, 1)
  const dialog = await open(child)
  await dialog.getByLabel('Новый тип').selectOption(task)
  await button(dialog, 'Проверить изменения').click()
  const confirm = button(dialog, 'Подтвердить преобразование')
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel('Включить в спринт прежнего родителя').check()
  await confirm.click()
  await expect(dialog).toHaveCount(0)
  const updated = await call<{ data: { id: string }[] }>(url)
  expect(updated.data.map((i) => i.id).sort()).toEqual([child.id, parent.id].sort())
})
