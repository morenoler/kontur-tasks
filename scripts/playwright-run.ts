import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFile, rm } from 'node:fs/promises'
import type { Run, Observation } from './journeys.js'

export class CheckError extends Error {}

export async function execute(command: string, args: string[], env: NodeJS.ProcessEnv, label: string) {
  const child = spawn(command, args, { env, stdio: 'inherit', windowsHide: true })
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', () => reject(new CheckError(`Не удалось запустить ${label}.`)))
    child.once('exit', resolve)
  })
  if (code !== 0) throw new CheckError(`${label} завершился с ошибкой.`)
}

export async function runBrowser(
  { milestone, story, viewport, grep }: Run,
  environment: NodeJS.ProcessEnv,
  browser: string,
  packaged = false,
): Promise<Observation[]> {
  const key = story ? randomUUID() : ''
  const capture = 'test-results/evidence/' + key + '.json'
  try {
    // Error-context accessibility dumps can include the value of a masked password field.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...environment,
      KONTUR_PACKAGED: packaged ? 'yes' : 'no',
      KONTUR_BROWSER: browser,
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
        /DATABASE|POSTGRES|DB_PASSWORD|SESSION_SECRET|METRICS_TOKEN|IDENTITY_REALMS|AI_OLLAMA_|INTEGRATION_MASTER_KEY|VAPID_PRIVATE_KEY|SMTP_|S3_|VERIFY_|KONTUR_(?:MIGRATION|RUNTIME)_FILE/i.test(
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
      if (!rows.length || rows.some((row) => row.story !== story || (viewport && row.viewport !== viewport)))
        throw new CheckError('Неполный результат ' + story)
      return rows
    }

    return []
  } finally {
    if (story) await rm(capture, { force: true })
  }
}
