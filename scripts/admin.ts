import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable, type Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { readConfig } from '../packages/adapters/src/config.js'
import { createDb, isDbReady } from '../packages/db/src/index.js'
import { createFirstOwner, type OwnerInput } from '../packages/domain/src/bootstrap.js'
import { Problem } from '../packages/domain/src/errors.js'

class InputError extends Error {}

export async function promptOwner(input: Readable, output: Writable): Promise<OwnerInput> {
  let hidden = false
  const terminal = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) output.write(chunk)
      done()
    },
  })
  const prompt = createInterface({ input, output: terminal, terminal: true, historySize: 0 })
  const stop = new AbortController()
  prompt.once('SIGINT', () => stop.abort())
  prompt.once('close', () => stop.abort())
  const ask = (label: string) => prompt.question(label, { signal: stop.signal })
  const secret = async (label: string) => {
    hidden = true
    try {
      output.write(label)
      return await ask('')
    } finally {
      hidden = false
      output.write('\n')
    }
  }
  try {
    const slug = await ask('Код организации (строчные латинские буквы, цифры и дефис) > ')
    const tenantName = await ask('Название организации > ')
    const email = await ask('Электронная почта владельца > ')
    const name = await ask('Имя владельца > ')
    const password = await secret('Пароль (12–128 знаков, ввод скрыт) > ')
    const repeated = await secret('Повторите пароль > ')
    if (password !== repeated) throw new InputError('Пароли не совпадают.')
    return { slug, tenantName, email, name, password }
  } finally {
    prompt.close()
    terminal.end()
  }
}

async function main() {
  if (process.argv.length > 2 || !process.stdin.isTTY || !process.stdout.isTTY) {
    throw new InputError('Запустите pnpm admin:create в интерактивном терминале без аргументов.')
  }
  const config = readConfig()
  const db = createDb(config.DATABASE_URL)
  try {
    if (!(await isDbReady(db))) throw new InputError('Проверьте доступность БД и примените миграции.')
    const answers = await promptOwner(process.stdin, process.stdout)
    const result = await createFirstOwner(db, answers)
    console.log(`Владелец создан. Организация ${result.tenant_id}.`)
  } finally {
    await db.destroy()
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error: unknown) => {
    if (error instanceof InputError) console.error(error.message)
    else if (error instanceof Problem && error.code === 'VALIDATION_ERROR')
      console.error('Проверьте данные владельца, код организации и длину пароля.')
    else if (error instanceof Problem && error.code === 'CONFLICT')
      console.error(
        'Организация или пользователь уже существуют. Проверьте владельца и используйте приглашения для действующих учётных записей.',
      )
    else if (error instanceof Error && error.name === 'AbortError') console.error('Ввод отменён.')
    else console.error('Не удалось создать владельца. Проверьте окружение и миграции.')
    process.exitCode = 1
  })
}
