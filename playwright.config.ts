import { existsSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { chromium, defineConfig } from '@playwright/test'

function browserPath() {
  const requested = process.env.PLAYWRIGHT_EXECUTABLE_PATH
  if (requested) {
    if (!isAbsolute(requested) || !existsSync(requested))
      throw new Error('PLAYWRIGHT_EXECUTABLE_PATH должен вести к исполняемому файлу браузера.')
    return requested
  }
  if (existsSync(chromium.executablePath())) return chromium.executablePath()
  if (process.platform !== 'win32') return undefined
  const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
  for (const folder of roots) {
    if (!folder) continue
    for (const part of ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']) {
      const file = join(folder, part)
      if (existsSync(file)) return file
    }
  }
  return undefined
}

const engine =
  process.env.KONTUR_BROWSER === 'firefox'
    ? 'firefox'
    : process.env.KONTUR_BROWSER === 'webkit'
      ? 'webkit'
      : 'chromium'
const step = process.env.KONTUR_MILESTONE ?? 'M0'
const milestone = /^M[0-6]$/.test(step) ? step.toLowerCase() : 'm0'
const story = /^AC-Q2-0[1-8]$/.test(process.env.KONTUR_STORY ?? '') ? process.env.KONTUR_STORY : undefined
const viewport = process.env.KONTUR_STORY_VIEWPORT === 'mobile' ? 'mobile' : 'desktop'
const shop = story === 'AC-Q2-01' || story === 'AC-Q2-03'
const packaged =
  !!story &&
  process.env.KONTUR_PACKAGED === 'yes' &&
  /^https:\/\/127\.0\.0\.1:\d{1,5}$/.test(process.env.KONTUR_E2E_ORIGIN ?? '')
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: shop || story === 'AC-Q2-06' ? 'q2-' + story.slice(-2) + '.spec.ts' : milestone + '*.spec.ts',
  outputDir: story
    ? './test-results/journeys/' + engine + '/' + story + (shop ? '/' + viewport : '')
    : './test-results/' + milestone + '/' + engine + (process.env.KONTUR_FILTERED === 'yes' ? '-target' : ''),
  reporter: [['list'], ['./scripts/playwright-reporter.ts']],
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: process.env.KONTUR_E2E_ORIGIN,
    // The harness verifies its ephemeral certificate before the browser connects.
    ignoreHTTPSErrors: packaged,
    browserName: engine,
    launchOptions: engine === 'chromium' ? { executablePath: browserPath() } : {},
    headless: true,
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
    actionTimeout: 8_000,
    navigationTimeout: 12_000,
    // Trace archives and videos can contain credentials. Capture only explicit public UI states.
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    {
      name: 'mobile',
      use: { viewport: { width: 360, height: 800 }, isMobile: engine !== 'firefox', hasTouch: true },
    },
  ],
})
