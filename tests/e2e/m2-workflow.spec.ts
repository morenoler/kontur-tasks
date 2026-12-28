import { expect, test, type Page, type Locator } from '@playwright/test'
import { signIn } from './m1-api.js'
import type { ProjectDetail, IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type { SchemeView } from '../../packages/contracts/src/workflows.js'
const button = (root: Locator | Page, name: string) => root.getByRole('button', { name, exact: true })
async function start(page: Page, base: string, shared = false) {
  const { call } = await signIn(page)
  const key = base + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Маршрут ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
    management_mode: shared ? 'COMPANY' : 'TEAM',
  })
  const create = (i: number) =>
    call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
      summary: 'Запуск ' + i,
      type_id: p.types.find((t) => t.code === 'TASK')!.id,
    })
  const open = async () => {
    await page.goto('/t/north/p/' + key + '/settings')
    await button(page, 'Настроить процесс').click({ timeout: 4000 })
    const dialog = page.getByRole('dialog', { name: 'Рабочий процесс', exact: true })
    await expect(dialog).toBeVisible()
    return dialog
  }
  return { p, call, key, create, open }
}
async function fits(root: Locator, name: string) {
  expect(await root.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  await root.page().screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' })
}
async function publish(page: Page, dialog: Locator) {
  await expect(dialog.getByText('Ошибок нет', { exact: true })).toBeVisible()
  await button(dialog, 'Опубликовать').press('Enter')
  const confirm = page.getByRole('dialog', { name: 'Опубликовать процесс?' })
  await button(confirm, 'Подтвердить публикацию').click()
  await expect(dialog).toBeHidden()
}
test('B3-04 B3-06 AC-B3-02: редактор процесса проверяет замену, переносит 15 задач и сохраняет исходную ревизию', async ({
  page,
}) => {
  const { p, open, create, call } = await start(page, 'WFM')
  const ids: string[] = []
  for (let i = 1; i <= 15; i++) ids.push((await create(i)).id)
  const editor = await open()
  await button(editor, 'Создать черновик').press('Enter')
  await editor.getByRole('radio', { name: 'Начальный статус В работе', exact: true }).check()
  await fits(editor, 'status-editor')
  await button(editor, 'Убрать статус Открыта').click()
  await button(editor, 'Сохранить и проверить').click()
  const replace = editor.getByLabel('Замена для Открыта', { exact: true })
  await expect(replace).toBeVisible()
  await expect(editor.getByText('Открыта · 15', { exact: true })).toBeVisible()
  await expect(button(editor, 'Опубликовать')).toBeDisabled()
  await fits(editor, 'status-mapping')
  await replace.selectOption({ label: 'В работе' })
  await button(editor, 'Сохранить и проверить').press('Enter')
  await publish(page, editor)
  const board = await call<{ columns: { count: number; data: IssueDetail[] }[] }>(
    '/boards/' + p.board_id + '?limit=100',
  )
  expect(board.columns.map((c) => c.count)).toEqual([0, 15, 0])
  expect(board.columns[1]!.data.map((row) => row.id).sort()).toEqual(ids.sort())
  const scheme = await call<SchemeView>('/schemes/' + p.scheme_id)
  expect(scheme.revisions).toEqual([2, 1])
  const again = await open()
  await again.getByLabel('Основа черновика').selectOption('revision:1')
  await button(again, 'Создать черновик').click()
  await expect(button(again, 'Убрать статус Открыта')).toBeVisible()
  await button(again, 'Удалить черновик').click()
  await button(page.getByRole('dialog', { name: 'Удалить черновик?' }), 'Да, удалить').click()
  await expect(again).toBeHidden()
  expect((await call<SchemeView>('/schemes/' + p.scheme_id)).revision).toBe(2)
})
test('B3-03 B3-04 B3-06: редактор процесса сохраняет правила и экран в локальной копии общей схемы', async ({
  page,
}) => {
  const { p, call, open, create } = await start(page, 'WFR', true)
  const field = await call<{ id: string }>('/projects/' + p.id + '/fields', 'POST', {
    name: 'Номер этапа',
    kind: 'NUMBER',
    options: [],
    read_roles: ['project_admin'],
    write_roles: ['project_admin'],
    contexts: [
      {
        project_id: null,
        type_id: null,
        default_value: null,
        screens: ['TRANSITION', 'VIEW'].map((operation) => ({ operation, required: false, position: 2 })),
      },
    ],
  })
  const dialog = await open()
  await expect(dialog.getByText('Локальная копия', { exact: true })).toBeVisible()
  await button(dialog, 'Создать черновик').click()
  await button(dialog, 'Переходы').click()
  await button(dialog, 'Изменить переход Начать работу').click()
  await dialog.getByLabel('Название перехода', { exact: true }).fill('Взять в план')
  await dialog.getByLabel('Новое условие').selectOption('role')
  await button(dialog, 'Добавить условие').click()
  await dialog.getByLabel('Роль в проекте', { exact: true }).selectOption('project_admin')
  await dialog.getByLabel('Новое действие').selectOption('flag')
  await button(dialog, 'Добавить действие').click()
  await dialog.getByLabel('Настроить экран перехода').check()
  await dialog.getByLabel('Обязательное поле Номер этапа').check()
  await fits(dialog, 'transition-editor')
  await button(dialog, 'Применить переход').click()
  await button(dialog, 'Сохранить и проверить').click()
  await expect(dialog.getByText('Ошибок нет', { exact: true })).toBeVisible()
  await button(dialog, 'Закрыть').click()
  const again = await open()
  await button(again, 'Продолжить черновик').click()
  await button(again, 'Сохранить и проверить').click()
  await publish(page, again)
  const current = await call<ProjectDetail>('/projects/' + p.id)
  expect(current.management_mode).toBe('TEAM')
  expect(current.scheme_id).not.toBe(p.scheme_id)
  const issue = await create(1)
  const path = '/issues/' + issue.id + '/transitions'
  const arc = (await call<{ data: Transition[] }>(path)).data[0]!
  expect(arc.name).toBe('Взять в план')
  expect(arc.fields.custom_fields![0]?.required).toBeTruthy()
  const changed = await call<IssueDetail>(
    path,
    'POST',
    { transition_id: arc.id, fields: { custom_fields: { [field.id]: 0 } } },
    issue.version,
  )
  expect(changed.flagged).toBeTruthy()
  expect(changed.version).toBe(2)
})

test('B3-04 B3-06 A3-04: редактор процесса сохраняет параллельные изменения в двух независимых черновиках', async ({
  page,
}) => {
  const { p, call, open } = await start(page, 'WFC')
  const endpoint = '/schemes/' + p.scheme_id
  const dialog = await open()
  await button(dialog, 'Создать черновик').click()
  await button(dialog, 'Переходы').click()
  await button(dialog, 'Изменить переход Начать работу').click()
  await dialog.getByLabel('Название перехода', { exact: true }).fill('Первый вариант')
  await button(dialog, 'Применить переход').click()
  const saved = await call<SchemeView>(endpoint)
  const source = saved.drafts[0]!
  const first = '/drafts/' + source.id
  const graph = structuredClone(saved.graph)
  graph.transitions.find((a) => a.code === 'TODO_DOING')!.name = 'Другой вариант'
  await call(first, 'PATCH', { graph }, source.version)
  await button(dialog, 'Сохранить и проверить').click()
  await expect(dialog.getByRole('alert')).toContainText('Версия черновика изменилась')
  await expect(dialog.getByText('Первый вариант', { exact: true })).toBeVisible()
  await button(dialog, 'Сравнить версии').click()
  await expect(dialog.getByText('Другой вариант', { exact: true })).toBeVisible()
  await button(dialog, 'Сохранить отдельно').click()
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await button(dialog, 'Сохранить и проверить').click()
  await expect(dialog.getByText('Ошибок нет', { exact: true })).toBeVisible()
  const { drafts, revision } = await call<SchemeView>(endpoint)
  expect(revision).toEqual(1)
  expect(drafts.length).toBe(2)
  for (const d of drafts) {
    const result = await call<{ graph: SchemeView['graph'] }>('/drafts/' + d.id)
    expect(result.graph.transitions.find((a) => a.code === 'TODO_DOING')!.name).toBe(
      d.id === source.id ? 'Другой вариант' : 'Первый вариант',
    )
  }
})
