import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'
import { availabilitySummary, calendarMonth } from '../../scripts/availability/month.js'
import { stages, type Observation } from '../../scripts/availability/probe.js'
import { availabilityPage } from '../../scripts/availability/view.js'
import { checkAccessibility } from './accessibility.js'

test('Q1-06 Q1-08: автономный отчёт о доступности различает сбой, пропуск и смену времени', async ({
  page,
}, info) => {
  const period = calendarMonth('2026-10', 'Europe/Berlin', new Date('2026-11-02T02:00Z'))
  const target = 'c'.repeat(64)
  const items: Observation[] = ['2026-10-25T00:30:00.000Z', '2026-10-25T01:30:00.000Z'].map(
    (started_at, i) => ({
      target,
      trace_id: randomUUID(),
      started_at,
      duration_ms: 130,
      steps: stages.map((stage) => ({ stage, duration_ms: 24 })),
      logout: i === 0 ? 'failed' : 'ok',
      error: i === 0 ? null : { stage: 'verify', reason: 'mismatch', status: null },
    }),
  )
  const file = info.outputPath('availability.html')
  await writeFile(file, availabilityPage(availabilitySummary(period, { target, items })))
  const external: string[] = []
  page.on('request', (req) => {
    if (!req.url().startsWith('file:')) external.push(req.url())
  })
  await page.goto(pathToFileURL(file).href)
  await expect(page.getByRole('heading', { name: 'Неполные данные' })).toBeVisible()
  await expect(page.locator('.days li')).toHaveCount(31)
  await expect(page.locator('li').filter({ has: page.locator('time[datetime="2026-10-25"]') })).toContainText(
    'Успешно 1 из 1 500',
  )
  await expect(page.locator('.problems')).toContainText(items[1]!.trace_id)
  await expect(page.locator('.problems')).toContainText('запись не подтверждена')
  await expect(page.locator('.problems')).toContainText('Нет данных')
  await expect(page.getByText(/Сбоев выхода/)).toBeVisible()
  await checkAccessibility(page)
  for (const width of [320, 360, 720, 1024]) {
    await page.setViewportSize({ width, height: 760 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await page.emulateMedia({ media: 'print' })
  await expect(page.getByRole('heading', { name: 'По дням' })).toBeVisible()
  expect(external).toEqual([])
})
