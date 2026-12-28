import { expect, test } from '@playwright/test'
import type { OrganizationPolicy } from '../../packages/contracts/src/policy.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { btn, capture } from './m3-analytics-helpers.js'
import { action, field } from './m6-discovery-helpers.js'
import { preparePortfolio } from './m6-portfolio-helpers.js'

test('S4-06: импорт работ Jira и Azure DevOps через файл, сопоставление, версии и повтор без дубликатов', async ({
  page,
}) => {
  test.setTimeout(115000)
  const { call, me, project, firstTeam, secondTeam, key } = await preparePortfolio(page, 'PIM')
  const path = '/organization/grants'
  const old = await call<OrganizationPolicy>(path)
  const granted = await call<OrganizationPolicy>(
    path,
    'PUT',
    {
      grants: [
        ...old.grants.filter(
          (g) => !(g.action === 'bulk.use' && 'user_id' in g.subject && g.subject.user_id === me.user.id),
        ),
        { action: 'bulk.use', effect: 'ALLOW', subject: { user_id: me.user.id } },
      ],
    },
    old.version,
  )
  const status = (code: string) => project.statuses.find((s) => s.code === code)!.id
  try {
    const dialog = (name: string) => page.getByRole('dialog', { name, exact: true })
    const upload = dialog('Импорт из Jira и Azure DevOps')
    const map = dialog('Сопоставление')
    const preview = dialog('Предпросмотр')
    const open = async (azure: boolean, again = false) => {
      await page.goto('/t/north/portfolio')
      await btn(page, 'Импорт работ').click()
      await field(upload, 'Проект назначения').selectOption(project.id)
      await field(upload, 'Источник').selectOption(azure ? 'AZURE_DEVOPS' : 'JIRA')
      await field(upload, 'Пространство источника').fill(key)
      const file = field(upload, 'Файл JSON')
      if (!azure && !again) {
        await file.setInputFiles({
          name: 'failed.json',
          mimeType: 'application/json',
          buffer: Buffer.from('[{"id":1,"summary":"Ошибка","status":"Open"}]'),
        })
        await action(page, btn(upload, 'Разобрать файл'), 'POST', '/portfolio/imports/inspect', 422)
        await expect(upload.getByRole('alert')).toContainText('Нет команды')
      }
      await file.setInputFiles('tests/fixtures/imports/portfolio-' + (azure ? 'azure' : 'jira') + '.json')
      await action(page, btn(upload, 'Разобрать файл'), 'POST', '/portfolio/imports/inspect')
      await expect(field(map, 'Тип работы')).toHaveValue(project.types.find((t) => t.level === 1)!.id)
      const proceed = btn(map, 'Проверить изменения')
      await expect(proceed).toBeDisabled()
      if (azure) {
        await field(map, 'Команда · Shop\\Map').selectOption(secondTeam.id)
        await field(map, 'Статус · New').selectOption(status('TODO'))
      } else {
        await field(map, 'Команда · Delivery').selectOption(firstTeam.id)
        await field(map, 'Команда · Payments').selectOption(secondTeam.id)
        await field(map, 'Статус · Active').selectOption(status('DOING'))
        await field(map, 'Статус · Closed').selectOption(status('DONE'))
        await expect(proceed).toBeDisabled()
        await field(map, 'Резолюция · Closed').selectOption(project.resolutions[0]!.id)
        if (!again) await capture(page, 'portfolio-import-mapping')
      }
      await expect(field(map, 'Обновить ранее импортированные работы')).not.toBeChecked()
      const result = await action(page, proceed, 'POST', '/portfolio/imports/preview')
      await expect(preview).toContainText(again ? 'Сохранить локальную версию' : 'Создать работу')
      return (await result.json()) as BatchPage
    }
    const accept = async (batch: BatchPage) => {
      await action(
        page,
        btn(preview, 'Подтвердить изменения'),
        'POST',
        '/batches/' + batch.id + '/execute',
        202,
      )
      await expect(page.locator('.job-row[aria-current=true]')).toContainText('Выполнено', { timeout: 20000 })
      const report = await call<BatchPage>('/batches/' + batch.id)
      expect(report.succeeded).toBe(batch.total)
      return report.data.map((r) => r.issue_id!)
    }
    const jira = await open(false)
    await expect(preview).toContainText('DEL-31')
    await expect(preview).toContainText(firstTeam.name)
    await expect(preview).toContainText('Путь по статусам')
    await capture(page, 'portfolio-import-preview')
    const ids = await accept(jira)
    const azure = await open(true)
    await expect(preview).toContainText('Отслеживание адреса')
    const extra = await accept(azure)
    expect(new Set([...ids, ...extra]).size).toBe(3)
    const prior = await call<IssueDetail>('/issues/' + ids[0])
    expect(prior.status.code).toBe('DOING')
    const copy = await open(false, true)
    expect(await accept(copy)).toEqual(ids)
    expect((await call<IssueDetail>('/issues/' + ids[0])).version).toBe(prior.version)
  } finally {
    await call(path, 'PUT', { grants: old.grants }, granted.version)
  }
})
