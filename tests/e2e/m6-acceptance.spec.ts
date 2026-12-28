import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { test, expect } from '@playwright/test'
import { acceptancePage } from '../../scripts/release/acceptance-view.js'
import { collectEvidence } from '../../scripts/release/report.js'
import { capture } from './m3-analytics-helpers.js'
import { checkAccessibility } from './accessibility.js'

test('Q3-06 B2-05: автономный отчёт, фильтры, переходы к доказательствам и печать', async ({
  page,
}, info) => {
  test.setTimeout(90000)
  const data = await collectEvidence()
  const file = info.outputPath('acceptance.html')
  await writeFile(file, acceptancePage(data, { revision: null, dirty: null }))
  const requests: string[] = []
  const errors: string[] = []
  page.on('request', (request) => {
    if (!request.url().startsWith('file:')) requests.push(request.url())
  })
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text().slice(0, 180))
  })
  const url = pathToFileURL(file).href
  await page.goto(url)
  const visible = page.locator('.record:not([hidden])')
  const query = page.getByRole('searchbox')
  await expect(query).toBeVisible()
  await expect(visible).toHaveCount(20)
  await expect(page.locator('.adapters details')).not.toHaveCount(0)
  const verifyWidth = async () =>
    expect(
      await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('main,.filters,.record[open],.panel')].every(
          (n) => n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
    ).toBe(true)
  await verifyWidth()
  await page.locator('#next').click()
  await expect(visible).toHaveCount(40)
  await expect(visible.nth(20).locator('> summary')).toBeFocused()
  await page.locator('#all').click()
  await expect(visible).toHaveCount(data.entries.length)
  await expect(page.locator('.more')).toBeHidden()
  await query.fill(' q1-04 ')
  await expect(visible).toHaveCount(1)
  await expect(visible).toHaveId('Q1-04')
  const item = data.entries.find((r) => r.requirement === 'Q1-04')!
  for (const [id, value] of Object.entries({
    stage: item.milestone,
    kind: item.kind,
    package: item.package,
    state: item.state,
  }))
    await page.locator('#' + id).selectOption(value)
  await expect(visible).toHaveCount(1)
  await page.locator('#kind').selectOption('check')
  await expect(page.locator('#empty')).toBeVisible()
  await page.locator('.reset').click()
  await expect(query).toBeFocused()
  await expect(visible).toHaveCount(20)
  await query.fill('no-match-in-catalogue')
  await page.locator('.stories > summary').click()
  await page.locator('.stories a[href="#AC-Q2-08"]').click()
  const story = page.locator('#AC-Q2-08')
  await expect(story).toHaveJSProperty('open', true)
  await expect(story.locator('> summary')).toBeFocused()
  await expect(query).toHaveValue('')
  await query.fill('no-such-item')
  await page.locator('.stories a[href="#AC-Q2-08"]').click()
  await expect(story).toBeVisible()
  await page.locator('.reset').click()
  await page.emulateMedia({ media: 'print' })
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
  await expect(visible).toHaveCount(data.entries.length)
  await expect(page.locator('.adapters details:not([open])')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  await page.emulateMedia({ media: 'screen' })
  await expect(visible).toHaveCount(20)
  await expect(page.locator('.adapters details[open]')).toHaveCount(0)
  await expect(page.locator('.stories')).toHaveJSProperty('open', true)
  await page.goto(url + '#Q1-04')
  const row = page.locator('#Q1-04')
  await expect(row).toHaveJSProperty('open', true)
  await row.locator('details > summary').first().click()
  await query.fill('Q1-04')
  await page.locator('#registry').scrollIntoViewIfNeeded()
  for (const width of info.project.name === 'mobile' ? [360, 320] : [1440, 720]) {
    await page.setViewportSize({ width, height: 920 })
    await page.locator('#registry').evaluate((n) => n.scrollIntoView())
    await verifyWidth()
  }
  // WebKit adds a temporary inline stylesheet when Playwright captures a
  // screenshot. Assert CSP behaviour before invoking external audit tools.
  expect(requests).toEqual([])
  expect(errors).toEqual([])
  await checkAccessibility(page)
  await capture(page, 'registry')
})
