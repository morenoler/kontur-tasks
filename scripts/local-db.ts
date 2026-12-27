import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { parseEnv } from 'node:util'
import { join } from 'node:path'
import pg from 'pg'
import { initEnv } from './env.js'

if (process.platform !== 'win32' || process.arch !== 'x64')
  throw new Error('Use docker compose on this platform')
const operation = process.argv[2] ?? 'start'
if (!['start', 'stop', 'status'].includes(operation)) throw new Error('Use start, stop or status')
const bin = 'node_modules/@embedded-postgres/windows-x64/native/bin'
const dir = '.local/pgdata'
const data = ['-D', dir]
function run(name: string, args: string[], allowMissing = false) {
  const proc = spawnSync(join(bin, name + '.exe'), args, { windowsHide: true, stdio: 'inherit' })
  if (proc.error) throw proc.error
  if (allowMissing && proc.status === 3) return false
  if (proc.status !== 0) throw new Error(name + ' exited ' + proc.status)
  return true
}
// initdb embeds the absolute executable path in UTF-8 SQL on Windows.
function initialize(args: string[]) {
  if (Array.from(process.cwd()).every((c) => c.charCodeAt(0) < 128)) return run('initdb', args)
  const root = process.cwd()
  const subst = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'subst.exe')
  const letter = Array.from('ZYXWVUTSRQPONMLKJIH')
    .map((l) => l + ':')
    .find((l) => !existsSync(l + '/'))
  if (!letter || spawnSync(subst, [letter, root], { windowsHide: true }).status !== 0)
    throw new Error(
      'initdb requires a temporary drive letter for a non-ASCII path. Use Compose or an ASCII path.',
    )
  try {
    process.chdir(letter + '/')
    run('initdb', args)
  } finally {
    process.chdir(root)
    if (spawnSync(subst, [letter, '/d'], { windowsHide: true }).status !== 0)
      process.emitWarning('Could not unmap ' + letter)
  }
}
if (operation !== 'start') {
  if (!existsSync(dir)) throw new Error('Start local database first')
  if (run('pg_ctl', [...data, 'status'], true) && operation === 'stop')
    run('pg_ctl', [...data, '-m', 'fast', '-w', 'stop'])
} else {
  mkdirSync('.local', { recursive: true })
  initEnv('local')
  initEnv('test')
  const settings = parseEnv(readFileSync('.env', 'utf8'))
  const test = parseEnv(readFileSync('.env.test', 'utf8'))
  const port = Number(settings.POSTGRES_PORT)
  if (
    port !== Number(test.POSTGRES_PORT) ||
    settings.POSTGRES_USER !== test.POSTGRES_USER ||
    settings.POSTGRES_PASSWORD !== test.POSTGRES_PASSWORD
  ) {
    throw new Error('Expected the same local cluster in .env and .env.test')
  }
  if (!existsSync(dir + '/PG_VERSION')) {
    const file = '.local/pg-' + randomBytes(12).toString('hex') + '.tmp'
    writeFileSync(file, settings.POSTGRES_PASSWORD! + '\n', { flag: 'wx', mode: 0o600 })
    try {
      initialize([
        ...data,
        '-U',
        settings.POSTGRES_USER!,
        '--encoding=UTF8',
        '--locale=C',
        '--auth=scram-sha-256',
        '--pwfile=' + file,
      ])
    } finally {
      unlinkSync(file)
    }
  }
  if (!run('pg_ctl', [...data, 'status'], true)) {
    run('pg_ctl', [...data, '-l', '.local/postgres.log', '-o', '-h 127.0.0.1 -p ' + port, '-w', 'start'])
  }
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: settings.POSTGRES_USER,
    password: settings.POSTGRES_PASSWORD,
    database: 'postgres',
    connectionTimeoutMillis: 5000,
  })
  await client.connect()
  try {
    for (const name of [settings.POSTGRES_DB!, test.POSTGRES_DB!]) {
      const current = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])
      if (!current.rowCount) await client.query('CREATE DATABASE ' + pg.escapeIdentifier(name))
    }
    console.log('PostgreSQL ready on 127.0.0.1:' + port)
  } finally {
    await client.end()
  }
}
