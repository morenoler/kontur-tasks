import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { SandboxPackage } from '../../packages/contracts/src/sandbox.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { setup, capture, btn } from './m3-analytics-helpers.js'
import { signIn } from './m1-api.js'

test('X3-04 AC-X3-01: перенос вкладок JSON, проверка версии, отсутствие данных подключения и подтверждение', async ({
  page,
}) => {
  const { call, project, key } = await setup(page, 'SBOX')
  const target = '/projects/' + project.id
  const url = '/t/north/admin/sandbox'
  const requests: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/sandbox/preview')) requests.push('preview')
  })
  await page.goto('/t/north/admin/features')
  await page.getByRole('link', { name: 'Перенос конфигурации', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(url + '$'))
  await page.getByRole('combobox', { name: 'Проект', exact: true }).selectOption(project.id)
  const download = page.waitForEvent('download')
  await btn(page, 'Скачать пакет').click()
  const file = await download
  expect(file.suggestedFilename()).toContain(key)
  const raw = await readFile(await file.path(), 'utf8')
  const original = JSON.parse(raw) as SandboxPackage
  expect(original.format).toBe(1)
  expect(original.exclusions).toEqual(expect.arrayContaining(['CONNECTIONS', 'IDENTITIES', 'ISSUES']))
  expect(raw).not.toContain(project.id)
  expect(raw).not.toContain('@north.test')
  const upload = (packet: unknown) =>
    page
      .getByLabel('Файл конфигурации')
      .setInputFiles({
        name: 'config.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(packet)),
      })
  await upload({ ...original, unknown_key: 'reject' })
  await expect(page.getByRole('alert')).toContainText('Проверьте версию и содержимое файла')
  expect(requests).toEqual([])
  const next = {
    ...original,
    source_sandbox: true,
    source_channel: 'preview',
    navigation: {
      ...original.navigation,
      start_view: original.navigation.start_view === 'list' ? 'summary' : 'list',
    },
  }
  const head = next.workflow.states[0]!
  const remote = 'CUSTOM_ONE'
  head.code = remote
  const code = JSON.parse(raw).workflow.states[0].code as string
  for (const x of next.workflow.transitions) {
    if (x.from === code) x.from = remote
    if (x.to === code) x.to = remote
  }
  await upload(next)
  const first = page.getByRole('combobox', { name: 'Статус · ' + remote })
  await expect(first).toHaveValue('')
  await expect(btn(page, 'Проверить пакет')).toBeDisabled()
  const status = project.statuses.find((item) => item.code === code)!
  await first.selectOption(status.id)
  await btn(page, 'Проверить пакет').click()
  await expect(page.getByRole('heading', { name: 'Пакет готов к публикации' })).toBeVisible()
  const confirm = page.getByRole('checkbox', { name: /Подтверждаю публикацию/ })
  await expect(btn(page, 'Опубликовать конфигурацию')).toBeDisabled()
  await confirm.check()
  await expect(btn(page, 'Опубликовать конфигурацию')).toBeEnabled()
  await first.selectOption('')
  await expect(confirm).toHaveCount(0)
  expect((await call<ProjectDetail>(target)).start_view).toBe(original.navigation.start_view)
  await first.selectOption(status.id)
  await btn(page, 'Проверить пакет').click()
  await expect(confirm).not.toBeChecked()
  await confirm.check()
  await capture(page, 'sandbox-preview')
  await btn(page, 'Опубликовать конфигурацию').click()
  await expect(page.getByRole('heading', { name: 'Конфигурация опубликована' })).toBeVisible()
  expect((await call<ProjectDetail>(target)).start_view).toBe(next.navigation.start_view)
  expect(requests).toEqual(['preview', 'preview'])
})
test('X3-04 панель переноса скрыта для участников организации', async ({ page }) => {
  await signIn(page, 'ivan@north.test')
  await page.goto('/t/north/admin/sandbox')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByLabel('Файл конфигурации')).toHaveCount(0)
})
