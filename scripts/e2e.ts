import { mkdir, mkdtemp, cp, rm } from 'node:fs/promises'
import { dirname, basename } from 'node:path'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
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

async function main() {
  const { values } = parseArgs({
    options: {
      milestone: { type: 'string' },
      browser: { type: 'string', default: 'chromium' },
      'reuse-build': { type: 'boolean', default: false },
      partial: { type: 'boolean', default: false },
      grep: { type: 'string' },
    },
  })
  if (!['M0', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6'].includes(values.milestone ?? '')) {
    throw new CheckError('Укажите этап M0, M1, M2, M3, M4, M5 или M6 после --milestone.')
  }
  if (['M2', 'M3', 'M4', 'M5', 'M6'].includes(values.milestone!)) {
    if (!values.partial && !values.grep)
      throw new CheckError(
        'Приёмка ' + values.milestone + ' ещё не готова. Для проверки готовых сценариев добавьте --partial.',
      )
    console.log('Проверка доступных сценариев ' + values.milestone + '. Этап остаётся открытым.')
  }
  if (!['chromium', 'firefox', 'webkit'].includes(values.browser))
    throw new CheckError('Выберите chromium, firefox или webkit.')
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
    const { startM0 } = await import('../tests/e2e/setup.js')
    const run = await startM0(
      site,
      ['M2', 'M3', 'M4', 'M5', 'M6'].includes(values.milestone!),
      ['M3', 'M4', 'M5', 'M6'].includes(values.milestone!),
      values.milestone === 'M4',
      values.milestone === 'M5' || values.milestone === 'M6',
      values.milestone === 'M6',
    )
    try {
      // Error-context accessibility dumps can include the value of a masked password field.
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...run.environment,
        KONTUR_BROWSER: values.browser,
        KONTUR_FILTERED: values.grep ? 'yes' : 'no',
        KONTUR_MILESTONE: values.milestone,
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
        [cli, 'test', '--config', 'playwright.config.ts', ...(values.grep ? ['--grep', values.grep] : [])],
        env,
        'Playwright',
      )
    } finally {
      await run.close()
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
