import { test, expect, type Page, type Locator } from '@playwright/test'
import type { OrganizationPolicy } from '../../packages/contracts/src/policy.js'
import type { Accepted, Job } from '../../packages/contracts/src/jobs.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'

const button = (el: Page | Locator, name: string) => el.getByRole('button', { name, exact: true })
async function openFixture(page: Page, prefix: string) {
  const { call, me } = await signIn(page)
  const path = '/organization/grants'
  const old = await call<OrganizationPolicy>(path)
  const rules = {
    grants: [
      ...old.grants.filter(
        (g) => !(g.action === 'bulk.use' && 'user_id' in g.subject && g.subject.user_id === me.user.id),
      ),
      { action: 'bulk.use', effect: 'ALLOW', subject: { user_id: me.user.id } },
    ],
  }
  const granted = await call<OrganizationPolicy>(path, 'PUT', rules, old.version)
  const key = prefix + (test.info().project.name === 'mobile' ? 'M' : 'D')
  const p = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Операции ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const add = (summary: string) =>
    call<IssueDetail>('/projects/' + p.id + '/issues', 'POST', {
      type_id: p.types.find((type) => type.level === 0)!.id,
      summary,
    })
  const view = '/t/north/p/' + key + '/list'
  const restore = () => call(path, 'PUT', { grants: old.grants }, granted.version)
  return { call, p, key, view, add, restore }
}
test('W5-01 W5-02 AC-W5-01: выбор строк, подтверждение плана и конфликт независимой задачи', async ({
  page,
}) => {
  const { call, view, add, restore } = await openFixture(page, 'BLK')
  try {
    const first = await add('Смета'),
      changed = await add('Согласование'),
      last = await add('Подписание')
    await page.goto(view, { waitUntil: 'domcontentloaded' })
    await page.getByRole('checkbox', { name: 'Выбрать загруженные задачи' }).check()
    await expect(page.getByText('Выбрано · 3')).toBeVisible()
    await page.getByRole('checkbox', { name: 'Выбрать ' + last.key, exact: true }).uncheck()
    await expect(page.getByText('Выбрано · 2')).toBeVisible()
    await page.getByRole('checkbox', { name: 'Выбрать ' + last.key, exact: true }).check()
    await button(page, 'Изменить выбранные').click()
    const modal = page.getByRole('dialog')
    await expect(modal).toBeVisible()
    await expect(modal.getByText(/В выборке/)).toBeVisible()
    await modal.getByRole('combobox', { name: 'Поле', exact: true }).selectOption('labels')
    await modal.getByPlaceholder(/Через запятую/).fill('Релиз, Смета')
    await button(modal, 'Проверить изменения').click()
    await expect(modal.getByText('Релиз, Смета')).toHaveCount(3)
    await expect(modal.getByText(/План действует до/)).toBeVisible()
    await button(modal, 'Назад').click()
    await expect(modal.getByPlaceholder(/Через запятую/)).toHaveValue('Релиз, Смета')
    await button(modal, 'Проверить изменения').click()
    await expect(modal.getByText('Релиз, Смета')).toHaveCount(3)
    expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath('batch-review.png'), animations: 'disabled' })
    await call('/issues/' + changed.id, 'PATCH', { summary: 'Важная правка' }, 1)
    await button(modal, 'Подтвердить изменения').click()
    const job = page.locator('.job-row[aria-current=true]')
    await expect(job).toContainText('Выполнено частично', { timeout: 15000 })
    await button(job, 'Результаты по строкам').click()
    await expect(modal.getByText(/STALE_VERSION/)).toBeVisible()
    await expect(modal.getByText('Выполнено', { exact: true })).toHaveCount(2)
    for (const issue of [first, changed, last]) {
      const current = await call<IssueDetail>('/issues/' + issue.id)
      expect(current.version).toBe(2)
      expect(current.labels).toEqual(issue.id === changed.id ? [] : ['Релиз', 'Смета'])
    }
  } finally {
    await restore()
  }
})

test('W1-08 W5-01 W5-02 AC-W5-02: перенос семьи с явным выбором видимости и переход по старому ключу', async ({
  page,
}) => {
  const { call, p, key, view, restore } = await openFixture(page, 'MOV')
  try {
    const target = await call<ProjectDetail>('/projects', 'POST', {
      key: key + 'T',
      name: 'Получатель',
      kind: 'SOFTWARE',
      template: 'STANDARD',
    })
    const level = async (project: string, name: string) =>
      (
        await call<{ id: string }>('/projects/' + project + '/security-levels', 'POST', {
          name,
          members: [{ role: 'project_admin' }],
        })
      ).id
    const security_level_id = await level(p.id, 'Руководители')
    const next = await level(target.id, 'Координаторы')
    const resource = '/projects/' + p.id + '/issues'
    const root = await call<IssueDetail>(resource, 'POST', {
      type_id: p.types.find((r) => r.level === 0)!.id,
      summary: 'Договор',
      security_level_id,
    })
    const issues = [root]
    for (const summary of ['Проверка документа', 'Визирование'])
      issues.push(
        await call<IssueDetail>(resource, 'POST', {
          type_id: p.types.find((r) => r.level === -1)!.id,
          parent_id: root.id,
          summary,
        }),
      )
    await page.goto(view, { waitUntil: 'domcontentloaded' })
    await page.getByRole('checkbox', { name: 'Выбрать ' + root.key, exact: true }).check()
    await button(page, 'Изменить выбранные').click()
    const modal = page.getByRole('dialog')
    await modal.getByRole('combobox', { name: 'Действие', exact: true }).selectOption('MOVE')
    await modal.getByRole('combobox', { name: 'Проект назначения' }).selectOption(target.id)
    await modal.getByRole('combobox', { name: 'Видимость · Руководители' }).selectOption(next)
    await button(modal, 'Проверить изменения').click()
    await expect(modal.getByText('Координаторы', { exact: true })).toHaveCount(3)
    await expect(modal.getByText('Руководители', { exact: true })).toHaveCount(3)
    expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath('move-preview.png'), animations: 'disabled' })
    await button(modal, 'Подтвердить изменения').click()
    await expect(page.locator('.job-row[aria-current=true]')).toContainText('Выполнено', { timeout: 15000 })
    for (const issue of issues) {
      const moved = await call<IssueDetail>('/issues/by-key/' + issue.key)
      expect(moved.id).toBe(issue.id)
      expect(moved.project_id).toBe(target.id)
      expect(moved.security_level_id).toBe(next)
    }
    await page.goto('/t/north/i/' + root.key, { waitUntil: 'domcontentloaded' })
    await expect(page).toHaveURL(new RegExp('/i/' + target.key + '-1'))
  } finally {
    await restore()
  }
})

test('W5-03 AC-W5-03: импорт из файла определяет разделитель, отвергает цикл и создаёт родителя первым', async ({
  page,
}) => {
  const { call, p, key, view, restore } = await openFixture(page, 'IMP')
  try {
    await page.goto(view, { waitUntil: 'domcontentloaded' })
    await button(page, 'Импорт CSV').click()
    const modal = page.getByRole('dialog')
    const child = p.types.find((r) => r.level === -1)!.code
    const root = p.types.find((r) => r.level === 0)!.code
    const sample = modal.getByRole('link', { name: 'Скачать пример CSV' })
    const separator = modal.getByRole('combobox', { name: 'Разделитель' })
    await separator.selectOption('\t')
    const downloading = page.waitForEvent('download')
    await sample.press('Enter')
    const download = await downloading
    expect(download.suggestedFilename()).toBe('issues.csv')
    const filePath = test.info().outputPath('issues.csv')
    await download.saveAs(filePath)
    await separator.selectOption(';')
    await modal.locator('input[type=file]').setInputFiles(filePath)
    await expect(separator).toHaveValue('\t')
    await button(modal, 'Проверить импорт').click()
    await expect(modal.getByText('Подготовить выпуск', { exact: true })).toBeVisible()
    await expect(modal.getByText('Проверить описание изменений', { exact: true })).toBeVisible()
    await expect(modal.getByText('Запись родителя', { exact: true })).toBeVisible()
    await button(modal, 'Назад').click()
    const upload = async (parent: string) => {
      const file =
        '\uFEFFexternal_id,parent_external_id,Тип,Тема\r\n2,1,' +
        child +
        ',"Проверка, часть 1"\r\n1,' +
        parent +
        ',' +
        root +
        ',Расчёт\r\n'
      await modal
        .locator('input[type=file]')
        .setInputFiles({ name: 'Задачи.csv', mimeType: 'text/csv', buffer: Buffer.from(file) })
      await expect(modal.getByRole('combobox', { name: 'Разделитель' })).toHaveValue(',')
      await modal.getByRole('combobox', { name: 'Тема' }).selectOption('summary')
      await button(modal, 'Проверить импорт').click()
    }
    await upload('2')
    await expect(modal.getByRole('alert')).toContainText('Цикл')
    await upload('')
    await expect(modal.getByText('Проверка, часть 1', { exact: true })).toBeVisible()
    await expect(modal.getByText('Запись родителя', { exact: true })).toBeVisible()
    await button(modal, 'Назад').click()
    await expect(modal.getByRole('combobox', { name: 'Тема' })).toHaveValue('summary')
    expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath('csv-input.png'), animations: 'disabled' })
    await button(modal, 'Проверить импорт').click()
    await button(modal, 'Подтвердить изменения').click()
    const job = page.locator('.job-row[aria-current=true]')
    await expect(job).toContainText('Выполнено', { timeout: 15000 })
    await button(job, 'Результаты по строкам').click()
    await expect(modal.getByText('1 · ' + key + '-2', { exact: true })).toBeVisible()
    const a = await call<IssueDetail>('/issues/by-key/' + key + '-1')
    const b = await call<IssueDetail>('/issues/by-key/' + key + '-2')
    expect(a.summary).toBe('Расчёт')
    expect(b.parent_id).toBe(a.id)
  } finally {
    await restore()
  }
})

test('P5-01 Q1-04 A3-07: фоновый отчёт по 501 задаче после импорта открывается из проекта и списка заданий', async ({
  page,
}) => {
  test.setTimeout(95_000)
  const { call, p, key, restore } = await openFixture(page, 'RJOB')
  try {
    const plan = await call<BatchPage>('/imports/preview', 'POST', {
      project_id: p.id,
      mode: 'CREATE',
      default_type_id: p.types.find((t) => t.level === 0)!.id,
      csv: 'Название\n' + Array.from({ length: 501 }, (_, i) => 'Заявка ' + (i + 1)).join('\n'),
      delimiter: ';',
      mapping: { summary: 'Название' },
    })
    expect(plan.pending).toBe(501)
    const created = await call<Accepted>(
      '/batches/' + plan.id + '/execute',
      'POST',
      { confirm: true },
      plan.version,
    )
    await expect
      .poll(async () => (await call<Job>('/jobs/' + created.job_id)).state, {
        timeout: 65000,
        intervals: [300, 600, 1200],
      })
      .toBe('SUCCEEDED')
    await page.goto('/t/north/p/' + key + '/summary', { waitUntil: 'domcontentloaded' })
    const reports: string[] = []
    page.on('response', (response) => {
      if (response.url().endsWith('/reports/query') && response.status() === 202) reports.push(response.url())
    })
    const accepted = page.waitForResponse((r) => r.url().endsWith('/reports/query') && r.status() === 202)
    await button(page, 'Отчёт по проекту').press('Enter')
    const job: Accepted = await (await accepted).json()
    const modal = page.getByRole('dialog')
    await expect(button(modal, 'Осталось · 501')).toBeVisible({ timeout: 15000 })
    expect(reports).toHaveLength(1)
    await page.keyboard.press('Escape')
    await page.goto('/t/north/admin/jobs?job=' + job.job_id, { waitUntil: 'domcontentloaded' })
    const row = page.locator('.job-row[aria-current=true]')
    await expect(row).toContainText('Расчёт отчёта')
    await button(row, 'Открыть отчёт').click()
    await expect(modal).toContainText(p.name)
    const changes = modal.locator('.report-detail').filter({ hasText: 'Изменения' })
    await changes.locator('summary').press('Enter')
    await expect(changes.getByRole('listitem')).toHaveCount(50)
    await button(changes, 'Далее').press('Enter')
    await expect(changes.getByRole('status')).toHaveText('51–100 / 501')
    await expect(changes.getByRole('list')).toHaveAttribute('start', '51')
    await changes.locator('summary').press('Enter')
    await button(modal, 'Осталось · 501').press('Enter')
    await expect(modal.getByRole('link', { name: new RegExp(key + '-') }).first()).toBeVisible()
    expect(await modal.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath('report-ready.png'), animations: 'disabled' })
    expect(reports).toHaveLength(1)
  } finally {
    await restore()
  }
})
