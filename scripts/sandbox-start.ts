import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { CreateBucketCommand, HeadBucketCommand, S3ServiceException } from '@aws-sdk/client-s3'
import { moduleCodes, sandboxBlocked, type Feature } from '../packages/contracts/src/feature-options.js'
import { readConfig, type Config } from '../packages/adapters/src/config.js'
import { objectClient, prepareBucket } from '../packages/adapters/src/objects.js'
import { migrate } from '../packages/db/src/migrate.js'
import { createDb, type Db, withTenant } from '../packages/db/src/index.js'
import { createFirstOwner } from '../packages/domain/src/bootstrap.js'
import { asMember } from '../packages/domain/src/context.js'
import { updateFeatures } from '../packages/domain/src/features.js'
import { createProject } from '../packages/domain/src/projects.js'

export function sandboxModules(value: string) {
  const entries = [...new Set(value.split(',').map((m) => m.trim()))]
  const modules = moduleCodes.filter((m) => entries.includes(m) && !sandboxBlocked.has(m))
  if (modules.length !== entries.length || !modules.includes('SANDBOX'))
    throw new Error('Недопустимый модуль песочницы')
  return modules
}

export async function provisionSandbox(db: Db, config: Config, password: string, modules: Feature[]) {
  if (!config.sandbox) throw new Error('Требуется изолированное окружение')
  const slug = 'sandbox'
  const existing = await db.selectFrom('tenants').where('slug', '=', slug).select('id').executeTakeFirst()
  const email = 'owner@sandbox.invalid'
  const created = existing
    ? await withTenant(db, existing.id, async (tx) => {
        // Организация и первый владелец создаются одной транзакцией. Повторный запуск
        // возобновляет только оставшийся шаг при пустой конфигурации песочницы.
        if (
          await tx
            .selectFrom('tenant_features')
            .select('id')
            .where('tenant_id', '=', existing.id)
            .executeTakeFirst()
        )
          return
        const owner = await tx
          .selectFrom('memberships as m')
          .innerJoin('users as u', 'u.id', 'm.user_id')
          .where('m.tenant_id', '=', existing.id)
          .where('m.role', '=', 'owner')
          .where('u.email', '=', email)
          .select(['m.user_id', 'm.tenant_id'])
          .executeTakeFirst()
        if (
          !owner ||
          (await tx
            .selectFrom('projects')
            .select('id')
            .where('tenant_id', '=', existing.id)
            .executeTakeFirst())
        )
          throw new Error('Проверьте начальное состояние песочницы')
        return owner
      })
    : await createFirstOwner(db, {
        slug,
        tenantName: 'Песочница',
        email,
        name: 'Администратор',
        password,
      })
  if (!created) return false
  const who = { ...created, trace_id: randomUUID() }
  await asMember(db, who, async (tx, ctx) => {
    await updateFeatures(tx, ctx, { profile: 'SCALE', modules }, 1)
    await createProject(tx, ctx, {
      key: 'CHECK',
      name: 'Проверка настроек',
      kind: 'SOFTWARE',
      template: 'STANDARD',
    })
  })
  return true
}

export function checkSandboxDatabase(config: Config, admin: string) {
  if (!config.sandbox) throw new Error('Включите режим песочницы')
  const user = new URL(config.DATABASE_URL),
    owner = new URL(admin)
  if (
    owner.host !== user.host ||
    owner.pathname !== user.pathname ||
    owner.search ||
    user.search ||
    !user.pathname.endsWith('_sandbox')
  )
    throw new Error('Проверьте адрес базы данных песочницы')
}

export async function prepareSandboxStorage(config: Config) {
  if (!config.sandbox) throw new Error('Требуется изолированное хранилище')
  const client = objectClient(config),
    Bucket = config.S3_BUCKET
  try {
    for (let i = 0; i < 30; i++) {
      try {
        try {
          await client.send(new HeadBucketCommand({ Bucket }))
        } catch (error) {
          if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404)) throw error
          await client.send(new CreateBucketCommand({ Bucket }))
        }
        await prepareBucket(client, Bucket)
        return
      } catch {
        if (i === 29) throw new Error('Хранилище не готово')
        await delay(1000)
      }
    }
  } finally {
    client.destroy()
  }
}

async function start() {
  const config = readConfig()
  const admin = process.env.DATABASE_ADMIN_URL ?? ''
  checkSandboxDatabase(config, admin)
  const modules = sandboxModules(process.env.SANDBOX_MODULES ?? '')
  const password = (await readFile('/run/secrets/sandbox_owner', 'utf8')).trim()
  await migrate(admin, config.DATABASE_URL)
  await prepareSandboxStorage(config)
  const db = createDb(config.DATABASE_URL)
  try {
    await provisionSandbox(db, config, password, modules)
  } finally {
    await db.destroy()
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await start()
    console.log('Песочница готова.')
  } catch {
    console.error('Ошибка инициализации песочницы. Проверьте конфигурацию, состояние БД и хранилища.')
    process.exitCode = 1
  }
}
