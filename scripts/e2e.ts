import { CheckError, execute, runBrowser } from './playwright-run.js'
import { checkoutFacts, finishedCheckout } from './checkout.js'
import { checkWebBuild, recordedBuild, webBuild } from './web-build.js'
import { checkObservations, selectStories, storyRuns, type Run, type Observation } from './journeys.js'
import { mkdir, mkdtemp, cp, rm, writeFile } from 'node:fs/promises'
import { dirname, basename, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

function runs(
  milestone: string | undefined,
  journeys: boolean,
  stories: string[] | undefined,
  partial: boolean,
  grep?: string,
): Run[] {
  if (journeys) {
    if (milestone !== undefined || partial || grep !== undefined)
      throw new CheckError('Для test:journeys выбирайте истории через --story.')
    try {
      return storyRuns(selectStories(stories))
    } catch {
      throw new CheckError('Укажите уникальные номера историй от AC-Q2-01 до AC-Q2-08.')
    }
  }
  if (stories) throw new CheckError('Выбор --story доступен в test:journeys.')
  if (!milestone || !/^M[0-6]$/.test(milestone))
    throw new CheckError('Укажите этап M0, M1, M2, M3, M4, M5 или M6 после --milestone.')
  if (!['M0', 'M1'].includes(milestone)) {
    if (!partial && !grep)
      throw new CheckError(
        'Приёмка ' + milestone + ' ещё не готова. Для проверки готовых сценариев добавьте --partial.',
      )
    console.log('Проверка доступных сценариев ' + milestone + '. Этап остаётся открытым.')
  }
  return [{ milestone, grep }]
}

async function main() {
  const { values } = parseArgs({
    options: {
      milestone: { type: 'string' },
      journeys: { type: 'boolean', default: false },
      story: { type: 'string', multiple: true },
      browser: { type: 'string', default: 'chromium' },
      'reuse-build': { type: 'boolean', default: false },
      partial: { type: 'boolean', default: false },
      grep: { type: 'string' },
      delivery: { type: 'string' },
    },
  })
  const plan = runs(values.milestone, values.journeys, values.story, values.partial, values.grep)
  const checkout = values.journeys ? checkoutFacts() : undefined
  const started_at = new Date().toISOString()
  const observed: Observation[] = []
  const ids = values.journeys ? selectStories(values.story) : []
  const name = values.story ? '-' + ids.map((x) => x.slice(-2)).join('-') : ''
  if (!['chromium', 'firefox', 'webkit'].includes(values.browser))
    throw new CheckError('Выберите chromium, firefox или webkit.')
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync('.local/browsers'))
    process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.local/browsers')
  if (values.delivery !== undefined) {
    if (!values.journeys || values['reuse-build'] || !/^[a-f0-9]{40}$/.test(values.delivery))
      throw new CheckError('Укажите полный SHA в test:journeys --delivery без --reuse-build.')
    const { runPackaged } = await import('./release/packaged.js')
    try {
      await runPackaged(values.delivery, values.browser, ids, name)
    } catch (error) {
      if (error instanceof CheckError) throw error
      throw new CheckError('Проверьте состав поставки, Docker, образы, OpenSSL и установку браузеров.')
    }
    return
  }
  const report = 'reports/journeys/' + values.browser + name + '.json'
  if (values.journeys) {
    await mkdir('reports/journeys', { recursive: true })
    await writeFile(
      report,
      JSON.stringify({ success: false, ...checkout, started_at, browser: values.browser, ids }) + '\n',
    )
  }
  process.loadEnvFile('.env.test')
  if (
    process.env.NODE_ENV !== 'test' ||
    !process.env.TEST_DATABASE_URL ||
    !process.env.TEST_DATABASE_ADMIN_URL
  ) {
    throw new CheckError('Подготовьте отдельную тестовую среду командой pnpm env:init --profile test.')
  }

  const root = resolve('.local/e2e-sites')
  await mkdir(root, { recursive: true })
  const site = await mkdtemp(resolve(root, 'web-'))
  try {
    if (values['reuse-build']) {
      if (!existsSync('dist/web/index.html')) throw new CheckError('Сначала выполните pnpm build.')
      await cp('dist/web', site, { recursive: true })
    } else {
      const vite = resolve(dirname(fileURLToPath(import.meta.resolve('vite/package.json'))), 'bin/vite.js')
      await execute(
        process.execPath,
        [vite, 'build', '--config', 'apps/web/vite.config.ts', '--outDir', site],
        { ...process.env, NODE_ENV: 'production' },
        'Vite',
      )
    }
    const current = webBuild(site)
    if (values['reuse-build']) {
      try {
        checkWebBuild(current, recordedBuild())
      } catch {
        throw new CheckError('Не удалось подтвердить сборку веб-клиента. Повторите pnpm build.')
      }
    }
    const { startM0 } = await import('../tests/e2e/setup.js')
    for (const item of plan) {
      const { milestone, story, viewport } = item
      if (story) console.log(story, viewport ?? 'desktop + mobile')
      const run = await startM0(site, {
        files: !['M0', 'M1'].includes(milestone),
        automation: !['M0', 'M1', 'M2'].includes(milestone),
        identity: milestone === 'M4',
        service: milestone === 'M5' || milestone === 'M6',
        assistant: milestone === 'M6',
        examples: milestone === 'M6' && !story,
        shop: !!viewport,
      })
      try {
        observed.push(...(await runBrowser(item, run.environment, values.browser)))
      } finally {
        await run.close()
      }
    }
    if (values.journeys) {
      const tests = checkObservations(ids, observed)
      await writeFile(
        report,
        JSON.stringify(
          {
            success: true,
            ...finishedCheckout(checkout!),
            web_sha256: current.web_sha256,
            reuse_build: values['reuse-build'],
            started_at,
            finished_at: new Date().toISOString(),
            browser: values.browser,
            ids,
            tests,
          },
          null,
          2,
        ) + '\n',
      )
      console.log(report)
    }
  } finally {
    if (dirname(site) === root && /^web-[a-zA-Z0-9]{6}$/.test(basename(site)))
      await rm(site, { recursive: true, force: true, maxRetries: 3 })
  }
}

main().catch((error: unknown) => {
  if (error instanceof CheckError) console.error(error.message)
  else {
    const code =
      error instanceof Error &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^[A-Z0-9_]+$/.test(error.code)
        ? ` (${error.code})`
        : ''
    console.error(`Не удалось выполнить E2E${code}. Проверьте .env.test, PostgreSQL и сборку приложения.`)
  }
  process.exitCode = 1
})
