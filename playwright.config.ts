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
const milestone =
  process.env.KONTUR_MILESTONE === 'M3'
    ? 'm3'
    : process.env.KONTUR_MILESTONE === 'M2'
      ? 'm2'
      : process.env.KONTUR_MILESTONE === 'M1'
        ? 'm1'
        : 'm0'
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: milestone + '*.spec.ts',
  outputDir:
    './test-results/' + milestone + '/' + engine + (process.env.KONTUR_FILTERED === 'yes' ? '-target' : ''),
  reporter: [['list'], ['./scripts/playwright-reporter.ts']],
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: process.env.KONTUR_E2E_ORIGIN,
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
