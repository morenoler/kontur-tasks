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
  const { values } = parseArgs({ options: { milestone: { type: 'string' } } })
  if (!['M0', 'M1'].includes(values.milestone ?? '')) {
    throw new CheckError('Укажите этап M0 или M1 после --milestone.')
  }
  const pnpm = process.env.npm_execpath
  if (!pnpm) throw new CheckError('Запустите проверку через pnpm test:e2e --milestone M0.')
  process.loadEnvFile('.env.test')
  if (
    process.env.NODE_ENV !== 'test' ||
    !process.env.TEST_DATABASE_URL ||
    !process.env.TEST_DATABASE_ADMIN_URL
  ) {
    throw new CheckError('Подготовьте отдельную тестовую среду командой pnpm env:init --profile test.')
  }

  const js = /\.[cm]?js$/i.test(pnpm)
  await execute(
    js ? process.execPath : pnpm,
    js ? [pnpm, 'build'] : ['build'],
    { ...process.env, NODE_ENV: 'production' },
    'pnpm build',
  )

  const { startM0 } = await import('../tests/e2e/setup.js')
  const run = await startM0()
  try {
    // Error-context accessibility dumps can include the value of a masked password field.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...run.environment,
      KONTUR_MILESTONE: values.milestone,
      PLAYWRIGHT_NO_COPY_PROMPT: '1',
    }
    delete env.NO_COLOR
    // Browser tests only need the site, ephemeral mailbox and test credentials.
    for (const key of Object.keys(env)) {
      if (/DATABASE|POSTGRES|DB_PASSWORD|SESSION_SECRET|METRICS_TOKEN|SMTP_|S3_/.test(key)) delete env[key]
    }
    const cli = fileURLToPath(import.meta.resolve('@playwright/test/cli'))
    await execute(process.execPath, [cli, 'test', '--config', 'playwright.config.ts'], env, 'Playwright')
  } finally {
    await run.close()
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
