import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const secret = () => randomBytes(32).toString('hex')

// Секреты экземпляра создаются с нуля. Здесь нет чтения .env или копирования
// значений из окружения приложения, даже если оператор запустил обе среды.
export function initSandbox(channel: string, version: string, root = process.cwd()) {
  if (
    !['preview', 'stable'].includes(channel) ||
    !/^\d+\.\d+\.\d+([.-][a-zA-Z0-9][a-zA-Z0-9.-]{0,60})?$/.test(version)
  )
    throw new Error('Укажите канал preview или stable и номер версии, например 0.1.0')
  const base = resolve(root, '.local/sandbox'),
    dir = resolve(base, channel)
  mkdirSync(base, { recursive: true, mode: 0o700 })
  try {
    mkdirSync(dir, { mode: 0o700 })
  } catch {
    throw new Error('Проверьте каталог песочницы. Повторный запуск не перезаписывает существующие ключи.')
  }
  const modules = ['FILES', 'FORMS', 'AUTOMATION', 'REPORTS', 'GOALS', 'SANDBOX']
  if (channel === 'preview') modules.push('PLANS', 'SERVICE')
  const env = {
    KONTUR_SANDBOX_CHANNEL: channel,
    // Compose монтирует файл владельца с хостовыми правами 0600.
    KONTUR_SANDBOX_INIT_USER: [process.getuid?.() ?? 1000, process.getgid?.() ?? 1000].join(':'),
    KONTUR_SANDBOX_IMAGE: 'kontur-tasks-sandbox:' + channel + '-' + version,
    KONTUR_SANDBOX_PORT: channel === 'preview' ? '3211' : '3210',
    KONTUR_SANDBOX_MODULES: modules.join(','),
    KONTUR_SANDBOX_ADMIN: secret(),
    KONTUR_SANDBOX_APP: secret(),
    KONTUR_SANDBOX_SESSION: secret(),
    KONTUR_SANDBOX_METRICS: secret(),
    KONTUR_SANDBOX_S3_KEY: randomBytes(10).toString('hex').toUpperCase(),
    KONTUR_SANDBOX_S3_SECRET: secret(),
  }
  const file = resolve(dir, '.env')
  writeFileSync(
    file,
    Object.entries(env)
      .map((pair) => pair.join('='))
      .join('\n') + '\n',
    { mode: 0o600, flag: 'wx' },
  )
  writeFileSync(resolve(dir, 'owner.txt'), secret() + '\n', { mode: 0o600, flag: 'wx' })
  return file
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    if (process.argv[2] !== 'init' || process.argv.length !== 5)
      throw new Error('Пример запуска: node --import tsx scripts/sandbox.ts init preview 0.1.0')
    const file = initSandbox(process.argv[3]!, process.argv[4]!)
    console.log('Готово. Файл окружения ' + file)
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Не удалось подготовить песочницу')
    process.exitCode = 1
  }
}
