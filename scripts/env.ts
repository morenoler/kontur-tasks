import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const secret = () => randomBytes(32).toString('hex')
export function initEnv(profile: string, dir = process.cwd(), env: NodeJS.ProcessEnv = process.env) {
  if (profile !== 'local' && profile !== 'test') throw new Error('Use --profile local or test')
  const target = resolve(dir, profile === 'local' ? '.env' : '.env.test')
  const local = resolve(dir, '.env')
  const test = resolve(dir, '.env.test')
  mkdirSync(resolve(dir, '.local'), { recursive: true })
  const read = (file: string) => (existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {})
  const previous = read(target)
  const generated = new Set([
    'DATABASE_ADMIN_URL',
    'DATABASE_URL',
    'APP_DB_PASSWORD',
    'SESSION_SECRET',
    'S3_ACCESS_KEY',
    'S3_SECRET_KEY',
    'POSTGRES_PASSWORD',
    'METRICS_TOKEN',
  ])
  const blanks = Object.keys(previous).filter((k) => generated.has(k) && !previous[k])
  for (const key of blanks) delete previous[key]
  const shared = profile === 'test' ? read(local) : read(test)
  const adminUser = previous.POSTGRES_USER ?? env.POSTGRES_USER ?? shared.POSTGRES_USER ?? 'postgres'
  const adminPass =
    previous.POSTGRES_PASSWORD ?? env.POSTGRES_PASSWORD ?? shared.POSTGRES_PASSWORD ?? secret()
  const pgPort = previous.POSTGRES_PORT ?? env.POSTGRES_PORT ?? shared.POSTGRES_PORT ?? '55432'
  const dbName =
    previous.POSTGRES_DB ??
    (profile === 'test'
      ? ((env.CI ? env.POSTGRES_DB : undefined) ?? 'kontur_test')
      : (env.POSTGRES_DB ?? 'kontur'))
  const appPass = previous.APP_DB_PASSWORD ?? shared.APP_DB_PASSWORD ?? secret()
  if (!/^[a-z0-9_]+$/.test(dbName) || (profile === 'test' && !dbName.endsWith('_test'))) {
    throw new Error('Unsafe database name. Test database must end in _test')
  }
  if (!/^[a-z_][a-z0-9_]+$/.test(adminUser) || !/^\d+$/.test(pgPort))
    throw new Error('Invalid Postgres settings')
  for (const password of [adminPass, appPass]) {
    if (!/^[A-Za-z0-9._~-]+$/.test(password)) throw new Error('Use a URL-safe database password in .env')
  }
  const database = (user: string, pw: string) => `postgresql://${user}:${pw}@127.0.0.1:${pgPort}/${dbName}`
  const values: Record<string, string> = {
    NODE_ENV: profile === 'test' ? 'test' : 'development',
    API_HOST: '127.0.0.1',
    API_PORT: profile === 'test' ? '3110' : '3100',
    WEB_ORIGIN: profile === 'test' ? 'http://127.0.0.1:3010' : 'http://127.0.0.1:3000',
    SESSION_SECRET: secret(),
    METRICS_TOKEN: secret(),
    MAIL_MODE: profile === 'test' ? 'file' : 'smtp',
    DEMO_ENABLED: 'false',
    POSTGRES_USER: adminUser,
    POSTGRES_DB: dbName,
    POSTGRES_PASSWORD: adminPass,
    POSTGRES_PORT: pgPort,
    APP_DB_PASSWORD: appPass,
    DATABASE_ADMIN_URL: database(adminUser, adminPass),
    DATABASE_URL: database('kontur_app', appPass),
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: '1025',
    MAIL_FROM: 'noreply@kontur.test',
    CLAMAV_HOST: '127.0.0.1',
    CLAMAV_PORT: '3310',
    S3_ENDPOINT: 'http://127.0.0.1:9000',
    S3_BUCKET: profile === 'test' ? 'kontur-test' : 'kontur',
    S3_ACCESS_KEY: shared.S3_ACCESS_KEY ?? 'konturlocal',
    S3_SECRET_KEY: shared.S3_SECRET_KEY ?? secret(),
  }
  if (profile === 'test') {
    values.TEST_DATABASE_ADMIN_URL = previous.DATABASE_ADMIN_URL ?? values.DATABASE_ADMIN_URL!
    values.TEST_DATABASE_URL = previous.DATABASE_URL ?? values.DATABASE_URL!
  }
  const missing = Object.entries(values).filter(([k]) => previous[k] === undefined)
  if (missing.length && blanks.length) {
    const original = readFileSync(target, 'utf8')
    const fixed = original
      .split(/\r?\n/)
      .map((line) => {
        const key = line.split('=')[0]?.trim()
        return key && blanks.includes(key) && values[key] ? key + '=' + values[key] : line
      })
      .join('\n')
    writeFileSync(target, fixed, { mode: 0o600 })
  }
  if (missing.length) {
    const data =
      (existsSync(target) ? '\n' : '') +
      missing
        .filter(([k]) => !blanks.includes(k))
        .map(([k, v]) => k + '=' + v)
        .join('\n') +
      '\n'
    writeFileSync(target, data, { flag: 'a', mode: 0o600 })
  }
  if (profile === 'test' && env.CI && !existsSync(local)) {
    writeFileSync(local, readFileSync(target), { flag: 'wx', mode: 0o600 })
  }
  return missing.length
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const pos = process.argv.indexOf('--profile')
  const profile = pos < 0 ? 'local' : (process.argv[pos + 1] ?? '')
  console.log(`${profile}: ${initEnv(profile)} settings initialized. Existing values preserved.`)
}
