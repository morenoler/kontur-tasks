import { randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { checkAvailability, observation, targetId, type Observation, type ProbeSettings } from './probe.js'

const site = z.strictObject({ target: targetId })
const privateFile = { flag: 'wx', mode: 0o600 }
const dayMs = 86_400_000

export class JournalError extends Error {}
export function journalDirectory(directory = process.env.AVAILABILITY_DIR ?? '.local/availability') {
  if (!directory.trim()) throw new JournalError('Укажите каталог журнала доступности.')
  return resolve(directory)
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

async function directoryExists(directory: string) {
  try {
    if (!(await lstat(directory)).isDirectory())
      throw new JournalError('Каталог журнала не должен быть ссылкой или файлом.')
    return true
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false
    throw error
  }
}

async function ensureDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await directoryExists(directory)
}

async function checkedFile<T>(directory: string, name: string, schema: z.ZodType<T>) {
  const file = join(directory, name)
  const stat = await lstat(file)
  const invalid = new JournalError('Повреждён файл журнала ' + name + '.')
  if (!stat.isFile() || stat.size > 4096) throw invalid
  if (stat.size === 0) return null
  const content = await readFile(file, 'utf8')
  try {
    return schema.parse(JSON.parse(content))
  } catch {
    throw invalid
  }
}

async function readTarget(directory: string) {
  const binding = await checkedFile(directory, 'site.json', site)
  if (!binding) throw new JournalError('Неверная привязка журнала.')
  return binding.target
}

// Publish a complete binding before an HTTP request. A concurrent initializer
// cannot overwrite it, even if the two processes use different credentials.
async function bind(directory: string, target: string) {
  await ensureDirectory(directory)
  const file = join(directory, 'site.json')
  try {
    await lstat(file)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    const tmp = join(directory, randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify(site.parse({ target })), privateFile)
    try {
      await link(tmp, file)
    } catch (cause) {
      if (!hasCode(cause, 'EEXIST')) throw cause
    } finally {
      await rm(tmp, { force: true })
    }
  }
  if ((await readTarget(directory)) !== target)
    throw new JournalError('Журнал закреплён за другим контуром, организацией, пользователем или проектом.')
}

function minuteKey(time: string) {
  return join(time.slice(0, 10), time.slice(11, 13) + time.slice(14, 16) + '.json')
}

export async function recordProbe(
  directory: string,
  config: ProbeSettings,
  startedAt = new Date(),
  probe = checkAvailability,
) {
  await bind(directory, config.target)
  const iso = startedAt.toISOString()
  await ensureDirectory(join(directory, iso.slice(0, 10)))
  const file = join(directory, minuteKey(iso))
  // Claim the minute first. A crash leaves an empty file (unknown outcome).
  // Even a failed check is never retried or replaced in the same minute.
  try {
    await writeFile(file, '', privateFile)
  } catch (error) {
    if (hasCode(error, 'EEXIST'))
      throw new JournalError('Минута уже занята. Повторная проверка не выполнялась.')
    throw error
  }
  const item = observation.parse(await probe(config, startedAt))
  if (item.target !== config.target || item.started_at !== iso)
    throw new JournalError('Наблюдение не соответствует запуску.')
  const tmp = file + '.' + randomUUID() + '.tmp'
  await writeFile(tmp, JSON.stringify(item) + '\n', privateFile)
  try {
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true })
  }
  return item
}

export async function readJournal(directory: string, from: number, until: number) {
  if (!(await directoryExists(directory))) throw new JournalError('Журнал доступности ещё не создан.')
  const target = await readTarget(directory)
  const items: Observation[] = []
  const first = minuteKey(new Date(from).toISOString())
  const end = minuteKey(new Date(until).toISOString())
  for (let date = Math.floor(from / dayMs) * dayMs; date < until; date += dayMs) {
    const day = new Date(date).toISOString().slice(0, 10)
    const folder = join(directory, day)
    if (!(await directoryExists(folder))) continue
    const names = (await readdir(folder))
      .filter((name) => {
        if (!name.endsWith('.json')) return false
        if (!/^(?:[01]\d|2[0-3])[0-5]\d\.json$/.test(name))
          throw new JournalError('Неизвестный файл в журнале за ' + day + '.')
        const path = join(day, name)
        return first <= path && path < end
      })
      .sort()
    for (let i = 0; i < names.length; i += 32) {
      const batch = await Promise.all(
        names.slice(i, i + 32).map(async (name) => {
          const item = await checkedFile(folder, name, observation)
          if (item && (item.target !== target || minuteKey(item.started_at) !== join(day, name)))
            throw new JournalError('Не совпадает контур или время наблюдения за ' + day + ' ' + name + '.')
          return item
        }),
      )
      for (const item of batch) if (item) items.push(item)
    }
  }
  return { target, items }
}
