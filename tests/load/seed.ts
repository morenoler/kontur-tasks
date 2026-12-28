import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { isLoopback } from '../../packages/adapters/src/config.js'
import { asMember } from '../../packages/domain/src/context.js'
import { provisionProject } from '../../packages/domain/src/projects.js'
import { createSession } from '../../packages/domain/src/session.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { temporaryDatabase } from '../fixtures/database.js'
import { distribution, profiles, type Profile, type Project, type Session } from './profile.js'

type Cluster = Awaited<ReturnType<typeof temporaryDatabase>>
const script = (name: string) => readFile(new URL(name + '.sql', import.meta.url), 'utf8')
export function isolatedCluster() {
  for (const value of [process.env.TEST_DATABASE_URL, process.env.TEST_DATABASE_ADMIN_URL]) {
    const url = new URL(value ?? '')
    if (
      !isLoopback(url.hostname) ||
      url.search ||
      !url.pathname.endsWith('_test') ||
      process.env.NODE_ENV !== 'test'
    )
      throw Error('Expected an isolated, local PostgreSQL test instance')
  }
  return temporaryDatabase()
}

async function projects(cluster: Cluster, c: pg.Client, counts: number[]) {
  await c.query(
    'create temp table load_projects(pos int primary key,tenant_id uuid,id uuid,owner_id uuid,key text,board uuid,total int,kind text)',
  )
  for (const [pos, total] of counts.entries()) {
    const [tenant_id, user_id] =
      pos % 2 ? ([smoke.south, smoke.owner] as const) : ([smoke.north, smoke.anna] as const)
    const key = 'LT' + String(pos).padStart(3, '0')
    const template = pos < 2 ? 'KANBAN' : pos < 4 ? 'SCRUM' : 'STANDARD'
    const p = await asMember(cluster.db, { tenant_id, user_id, trace_id: randomUUID() }, (tx, ctx) =>
      provisionProject(
        tx,
        ctx,
        { key, name: 'Поставка ' + key, kind: 'SOFTWARE', template },
        { project: randomUUID() },
      ),
    )
    await c.query('insert into load_projects values ($1,$2,$3,$4,$5,$6,$7,$8)', [
      pos,
      tenant_id,
      p.id,
      user_id,
      key,
      p.board_id,
      total,
      p.board_kind,
    ])
  }
  while (await drainOnce(cluster.db, { maxPerTenant: 100 })) {
    /* drain setup events only */
  }
}

async function sessions(cluster: Cluster, c: pg.Client, count: number, sprintSize: number) {
  const users = await c.query<{ id: string; tenant_id: string; n: number }>(
    'select * from load_people order by n limit $1',
    [count],
  )
  const sessions: Session[] = []
  for (const user of users.rows) {
    const { token, csrf_token: csrf } = await cluster.db
      .transaction()
      .execute((tx) => createSession(tx, user.id, cluster.config.SESSION_SECRET))
    const assigned = await c.query<Project>(
      `select p.id,p.key,p.board,p.total,p.kind from load_projects p
      join project_members m on m.project_id=p.id where m.user_id=$1 and p.pos not in(2,3) order by p.pos`,
      [user.id],
    )
    const primary = assigned.rows[0]!
    const {
      rows: [sprint],
    } = await c.query<{ id: string }>('select id from sprints where tenant_id=$1', [user.tenant_id])
    const {
      rows: [edit],
    } = await c.query<Session['edit']>(
      `select id,version::int from issues where project_id=$1 and security_level_id is null
        order by key offset $2 limit 1`,
      [primary.id, Math.floor(user.n / 2)],
    )
    assert.ok(edit && sprint && primary && primary.kind === 'KANBAN')
    sessions.push({
      tenant: user.tenant_id,
      token,
      csrf,
      projects: assigned.rows,
      edit,
      sprint: sprint.id,
      sprintSize,
    })
  }
  assert.equal(sessions.length, count)
  assert.equal(new Set(sessions.map((x) => x.edit.id)).size, count)
  return sessions
}

async function inventory(c: pg.Client, counts: number[]) {
  const {
    rows: [stats],
  } = await c.query<{
    tenants: number
    projects: number
    users: number
    issues: number
    hidden: number
    comments: number
    events: number
    history: number
    projected: number
    largest: number
    sprint: number
  }>(`select (select count(*)::int from tenants) tenants,
    (select count(*)::int from projects) projects,(select count(*)::int from users) users,
    (select count(*)::int from issues) issues,(select count(*)::int from issues where security_level_id is not null) hidden,
    (select count(*)::int from comments) comments,(select count(*)::int from issue_changes) history,
    (select count(*)::int from outbox_events where aggregate_type='issue') events,
    (select count(*)::int from event_journal where aggregate_type='issue') projected,
    (select max(n)::int from (select count(*) n from board_ranks group by board_id) g) largest,
    (select max(n)::int from (select count(*) n from sprint_memberships group by sprint_id) g) sprint`)
  const issues = counts.reduce((a, b) => a + b, 0)
  assert.deepEqual(stats, {
    tenants: 2,
    projects: counts.length,
    users: counts.length * 10,
    issues,
    hidden: issues / 10,
    comments: issues * 5,
    history: issues * 10,
    events: issues * 10,
    projected: issues * 10,
    largest: counts[0],
    sprint: Math.min(500, counts[2]! * 0.9),
  })
  const {
    rows: [disk],
  } = await c.query(`select current_setting('server_version') postgres,
    pg_database_size(current_database())::float8 db_bytes,
    sum(pg_indexes_size(relid))::float8 index_bytes,
    pg_indexes_size('public.issues')::float8 issue_index_bytes from pg_stat_user_tables where schemaname='public'`)
  return { ...stats, ...disk }
}

export async function seed(cluster: Cluster, c: pg.Client, profile: Profile) {
  const started = performance.now()
  const preset = profiles[profile],
    counts = distribution(preset.small ? 'small' : 'full')
  const connected = await c.query<{ name: string }>('select current_database() as name')
  const name = connected.rows[0]!.name
  assert.ok(/^kontur_[a-f0-9]{18}_test$/.test(name) && new URL(cluster.adminUrl).pathname === '/' + name)
  await seedSmoke(cluster.db, cluster.config, randomBytes(24).toString('base64url'))
  await projects(cluster, c, counts)
  console.log('Проекты готовы ·', counts.length)
  await c.query(await script('seed'))
  console.log('Задачи, доски и спринты готовы')
  const slice = await script('history'),
    history = await script('events')
  for (let pos = 0; pos < counts.length; pos += 10) {
    await c.query(slice, [pos, pos + 9])
    await c.query(history)
    console.log('История проектов ·', Math.min(pos + 10, counts.length), '/', counts.length)
  }
  await c.query('analyze')
  const data = await inventory(c, counts)
  const group = await sessions(cluster, c, preset.sessions, data.sprint)
  const {
    rows: [csv],
  } = await c.query<{
    project_id: string
    type_id: string
  }>(`select p.id project_id,b.type_id from load_projects p
    join scheme_bindings b on b.project_id=p.id join issue_types it on it.id=b.type_id where p.pos=0 and it.code='TASK'`)
  assert.ok(csv)
  return { data: { ...data, setup_seconds: Math.round((performance.now() - started) / 1000) }, group, csv }
}
