import { randomUUID } from 'node:crypto'
import { checkoutFacts, finishedCheckout } from './checkout.js'
import { checkWebBuild, recordedBuild, webBuild } from './web-build.js'
import { checkObservations, selectStories, storyRuns, type Run, type Observation } from './journeys.js'
import { mkdir, mkdtemp, cp, rm, readFile, writeFile } from 'node:fs/promises'
import { dirname, basename, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

class CheckError extends Error {}

async function execute(command: string, args: string[], env: NodeJS.ProcessEnv, label: string) {
  const child = spawn(command, args, { env, stdio: 'inherit', windowsHide: true })
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', () => reject(new CheckError(`Не удалось запустить ${label}.`)))
    child.once('exit', resolve)
  })
  if (code !== 0) throw new CheckError(`${label} завершился с ошибкой.`)
}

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
  const report = 'reports/journeys/' + values.browser + name + '.json'
  if (values.journeys) {
    await mkdir('reports/journeys', { recursive: true })
    await writeFile(
      report,
      JSON.stringify({ success: false, ...checkout, started_at, browser: values.browser, ids }) + '\n',
    )
  }
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync('.local/browsers'))
    process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.local/browsers')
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
    for (const { milestone, story, viewport, grep } of plan) {
      const key = story ? randomUUID() : ''
      const capture = 'test-results/evidence/' + key + '.json'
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
        // Error-context accessibility dumps can include the value of a masked password field.
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          ...run.environment,
          KONTUR_BROWSER: values.browser,
          KONTUR_FILTERED: grep ? 'yes' : 'no',
          KONTUR_STORY: story ?? '',
          KONTUR_STORY_RUN: key,
          KONTUR_STORY_VIEWPORT: viewport ?? '',
          KONTUR_MILESTONE: milestone,
          PLAYWRIGHT_NO_COPY_PROMPT: '1',
        }
        delete env.NO_COLOR
        // Browser tests only need the site, ephemeral mailbox and test credentials.
        for (const key of Object.keys(env)) {
          if (
            /DATABASE|POSTGRES|DB_PASSWORD|SESSION_SECRET|METRICS_TOKEN|IDENTITY_REALMS|AI_OLLAMA_|INTEGRATION_MASTER_KEY|VAPID_PRIVATE_KEY|SMTP_|S3_/.test(
              key,
            )
          )
            delete env[key]
        }
        const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
        await execute(
          process.execPath,
          [
            cli,
            'test',
            '--config',
            'playwright.config.ts',
            ...(story || grep ? ['--grep', story || grep!] : []),
            ...(viewport ? ['--project', viewport] : []),
          ],
          env,
          'Playwright',
        )
        if (story) {
          const rows = JSON.parse(await readFile(capture, 'utf8')) as Observation[]
          if (
            !rows.length ||
            rows.some((row) => row.story !== story || (viewport && row.viewport !== viewport))
          )
            throw new CheckError('Неполный результат ' + story)
          observed.push(...rows)
        }
      } finally {
        try {
          await run.close()
        } finally {
          if (story) await rm(capture, { force: true })
        }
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
