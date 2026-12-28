import { test, expect, type Page, type Locator } from '@playwright/test'
import type { ProfileSettings } from '../../packages/contracts/src/features.js'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import { signIn } from './m1-api.js'
const btn = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })

test('X3-02 AC-X3-01: предварительный просмотр ограничений, скрытие команд и восстановление прежних данных', async ({
  page,
}) => {
  const { call } = await signIn(page, 'owner@north.test')
  const key = test.info().project.name === 'mobile' ? 'MODM' : 'MODD'
  const project = await call<ProjectDetail>('/projects', 'POST', {
    key,
    name: 'Модули ' + key,
    kind: 'SOFTWARE',
    template: 'STANDARD',
  })
  const base = '/t/north/p/' + project.key
  const admin = '/t/north/admin/features'
  const path = '/organization/features'
  const issue = await call<IssueDetail>('/projects/' + project.id + '/issues', 'POST', {
    summary: 'Проверка модулей ' + key,
    type_id: project.types.find((t) => t.level === 0)!.id,
  })
  const release = await call<{ id: string }>('/projects/' + project.id + '/releases', 'POST', { name: 'V1' })
  await call(
    '/issues/' + issue.id + '/releases',
    'PUT',
    { fix_ids: [release.id], affects_ids: [] },
    issue.version,
  )
  const original = await call<ProfileSettings>(path)
  try {
    await page.goto(base + '/summary')
    await page.getByRole('link', { name: 'Панель проекта' }).click()
    await expect(page.locator('.dashboard-widget')).toHaveCount(3)
    const dashboard = page.url()
    await page.goto(admin)
    await page.getByRole('radio', { name: /CUSTOM/ }).check()
    await page.getByRole('checkbox', { name: 'Отчёты и панели', exact: true }).uncheck()
    await page.getByRole('checkbox', { name: 'Автоматизация', exact: true }).uncheck()
    for (const name of ['Интеграции', 'Файлы и вложения', 'Формы', 'Каналы уведомлений', 'Команды и цели'])
      await page.getByRole('checkbox', { name, exact: true }).uncheck()
    await page.getByLabel('Активные пользователи', { exact: true }).fill('0')
    await expect(page.getByRole('main')).toContainText('Превышен лимит')
    await btn(page, 'Проверить изменения').click()
    const confirm = page.getByRole('dialog', { name: 'Изменение профиля' })
    await expect(confirm).toContainText('Отчёты и панели')
    await expect(confirm).toContainText('Автоматизация')
    expect((await call<ProfileSettings>(path)).version).toBe(original.version)
    expect(
      await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('dialog[open], main')].every(
          (e) => e.scrollWidth - e.clientWidth < 2,
        ),
      ),
    ).toBe(true)
    await page.screenshot({ path: test.info().outputPath('feature-confirm.png'), animations: 'disabled' })
    await btn(confirm, 'Применить профиль').click()
    await expect(confirm).toHaveCount(0)
    await expect.poll(async () => (await call<ProfileSettings>(path)).profile).toBe('CUSTOM')
    await page.goto(base + '/summary')
    await expect(page.getByRole('heading', { name: project.name })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Автоматизация', exact: true })).toHaveCount(0)
    await expect(btn(page, 'Отчёт по проекту')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Панель проекта' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Отчёты', exact: true })).toHaveCount(0)
    const blocked: string[] = []
    page.on('response', (response) => {
      if (response.status() === 403) blocked.push(new URL(response.url()).pathname)
    })
    await page.goto('/t/north/i/' + issue.key)
    await expect(page.getByRole('heading', { name: issue.summary })).toBeVisible()
    await expect(page.locator('input[type=file]')).toHaveCount(0)
    await page.goto(base + '/releases?release_id=' + release.id)
    await expect(btn(page, 'Метрики поставки')).toHaveCount(0)
    await btn(page, 'Заметки к выпуску').click()
    const notes = page.getByRole('dialog')
    await expect(notes.getByLabel('Куда отправить заметки')).toHaveCount(0)
    await btn(notes, 'Предпросмотр').click()
    await expect(notes.locator('.notes-body')).toContainText(issue.key)
    const download = page.waitForEvent('download')
    await btn(notes, 'Скачать Markdown').click()
    expect((await download).suggestedFilename()).toMatch(/\.md$/)
    await page.goto('/t/north/profile')
    await btn(page, 'Меню и уведомления').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByText('Получать уведомления по электронной почте')).toHaveCount(0)
    for (const url of [
      dashboard,
      base + '/reports',
      '/t/north/goals',
      '/t/north/admin/integrations',
      base + '/automation',
    ]) {
      await page.goto(url)
      await expect(page.getByRole('alert')).toContainText('Модуль отключён')
    }
    expect(blocked).toEqual([])
    await page.goto(admin)
    await page.getByRole('radio', { name: /SCALE/ }).check()
    await btn(page, 'Проверить изменения').click()
    await btn(confirm, 'Применить профиль').click()
    await expect.poll(async () => (await call<ProfileSettings>(path)).profile).toBe('SCALE')
    await page.goto(dashboard)
    await expect(page.locator('.dashboard-widget')).toHaveCount(3)
    await page.goto(base + '/summary')
    await expect(btn(page, 'Отчёт по проекту')).toBeVisible()
    await page.getByRole('link', { name: 'Отчёты', exact: true }).click()
    await expect(page.locator('.project-reports .report-result')).toBeVisible()
    await expect(page.getByRole('link', { name: 'Автоматизация', exact: true })).toBeVisible()
  } finally {
    const current = await call<ProfileSettings>(path)
    if (current.version !== original.version)
      await call(
        path,
        'PUT',
        { profile: original.profile, modules: original.modules, limits: original.limits },
        current.version,
      )
  }
})

test('X3-02: управление профилем недоступно обычному участнику', async ({ page }) => {
  await signIn(page, 'ivan@north.test')
  await page.goto('/t/north/admin/features')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(btn(page, 'Проверить изменения')).toHaveCount(0)
})
