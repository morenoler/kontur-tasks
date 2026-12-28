import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Config } from '../../adapters/src/config.js'
import { activeContext, type Context } from '../../domain/src/context.js'
import { hashPassword } from '../../domain/src/password.js'
import { provisionProject } from '../../domain/src/projects.js'
import type { Db, MembershipRole, Tx } from './index.js'
import { withLocalSeed, saveAccounts } from './seed.js'

export const examples = ['sprint', 'service', 'portfolio'] as const
export type Example = (typeof examples)[number]
const settings = {
  sprint: {
    prefix: 'a3',
    key: 'CART',
    name: 'Корзина и заказ',
    people: ['Анна Орлова', 'Иван Волков', 'Елена Лебедева'],
  },
  service: {
    prefix: 'a4',
    key: 'HELP',
    name: 'Служба ИТ',
    people: ['Мария Кузнецова', 'Андрей Петров', 'Дарья Смирнова', 'Олег Попов'],
  },
  portfolio: {
    prefix: 'a5',
    key: 'CITY',
    name: 'Доставка по городу',
    people: ['Алексей Никитин', 'Вера Павлова', 'Михаил Сергеев'],
  },
} as const
const handles = {
  sprint: ['lead', 'developer', 'reader'],
  service: ['lead', 'agent', 'customer', 'guest'],
  portfolio: ['lead', 'dispatch', 'store'],
} as const

export function exampleIds(name: Example) {
  const setup = settings[name]
  const id = (i: number) => setup.prefix + '000000-0000-4000-8000-' + String(i).padStart(12, '0')
  const slug = 'demo-' + name
  const people = setup.people.map((person, i) => ({
    id: id(10 + i),
    name: person,
    email: handles[name][i] + '@' + name + '.test',
    membership: id(20 + i),
    role: (i === 0 ? 'owner' : name === 'service' && i >= 2 ? 'customer' : 'member') as MembershipRole,
  }))
  return { tenant: id(1), project: id(2), key: setup.key, slug, people, issue: (n: number) => id(1000 + n) }
}

export function exampleCredentials(name: Example) {
  return '.local/' + name + '-accounts.json'
}

export type Workspace = {
  tx: Tx
  ctx: Context
  config: Config
  ids: ReturnType<typeof exampleIds>
  project: Awaited<ReturnType<typeof provisionProject>>
  board: string
  person: (index: number) => Promise<Context>
}

// Keep each workspace atomic. The marker is the set of stable identities and the
// original project, not the mutable tasks, team roster, sprint or delivery state.
export async function seedWorkspace(
  db: Db,
  config: Config,
  name: Example,
  prepare: (sample: Workspace) => Promise<void>,
  password?: string,
) {
  const ids = exampleIds(name),
    meta = settings[name]
  const origin = { id: ids.tenant, slug: ids.slug, name: meta.name }
  const file = exampleCredentials(name)
  const created = await withLocalSeed(db, config, password, async (tx) => {
    const tenant = await tx
      .selectFrom('tenants')
      .select(['id', 'slug'])
      .where((eb) => eb.or([eb('id', '=', ids.tenant), eb('slug', '=', ids.slug)]))
      .execute()
    await sql`select set_config('app.tenant_id',${ids.tenant}::uuid::text,true)`.execute(tx)
    if (tenant.length) {
      const memberships = await tx.selectFrom('memberships').select(['id', 'user_id']).execute()
      const matches = ids.people.every((p) =>
        memberships.some((m) => m.id === p.membership && m.user_id === p.id),
      )
      const project = await tx
        .selectFrom('projects')
        .select('id')
        .where('key', '=', ids.key)
        .where('id', '=', ids.project)
        .executeTakeFirst()
      if (
        tenant.length !== 1 ||
        tenant[0]!.id !== ids.tenant ||
        tenant[0]!.slug !== ids.slug ||
        !matches ||
        !project
      )
        throw new Error('Existing records conflict with the ' + name + ' fixture')
      return false
    }
    await tx.insertInto('tenants').values(origin).execute()
    const credentials: { email: string; password: string }[] = []
    for (const p of ids.people) {
      const secret = password ?? randomBytes(24).toString('base64url')
      await tx
        .insertInto('users')
        .values({
          id: p.id,
          name: p.name,
          email: p.email,
          password_hash: await hashPassword(secret),
          email_verified_at: new Date(),
        })
        .execute()
      if (password === undefined) credentials.push({ email: p.email, password: secret })
    }
    await tx
      .insertInto('memberships')
      .values(
        ids.people.map((p) => ({ id: p.membership, tenant_id: ids.tenant, user_id: p.id, role: p.role })),
      )
      .execute()
    const person = (index: number) =>
      activeContext(tx, { tenant_id: ids.tenant, user_id: ids.people[index]!.id, trace_id: randomUUID() })
    const service = name === 'service'
    const ctx = await person(0)
    const project = await provisionProject(
      tx,
      ctx,
      {
        key: ids.key,
        name: meta.name,
        kind: service ? 'SERVICE' : 'SOFTWARE',
        template: service ? 'SERVICE' : 'SCRUM',
      },
      { project: ids.project },
      service
        ? [{ user_id: ids.people[1]!.id, role: 'agent' }]
        : [
            { user_id: ids.people[1]!.id, role: 'member' },
            { user_id: ids.people[2]!.id, role: name === 'sprint' ? 'viewer' : 'member' },
          ],
    )
    const board = await tx
      .selectFrom('boards')
      .select('id')
      .where('home_project_id', '=', ids.project)
      .where('is_primary', '=', true)
      .executeTakeFirstOrThrow()
    await prepare({ tx, ctx: await person(0), config, ids, project, board: board.id, person })
    if (credentials.length) await saveAccounts(file, credentials)
    return true
  })
  return { created, file, slug: ids.slug, project: ids.key }
}
