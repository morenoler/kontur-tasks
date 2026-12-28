import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { agentRequestSchema, portalRequest } from '../../packages/contracts/src/service.js'
import { withTenant } from '../../packages/db/src/index.js'
import { exampleIds, examples } from '../../packages/db/src/sample-workspace.js'
import { seedExample } from '../../packages/db/src/seed-examples.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { asMember } from '../../packages/domain/src/context.js'
import { editIssue } from '../../packages/domain/src/issues.js'
import { getIssue } from '../../packages/domain/src/issue-read.js'
import { getPeriod } from '../../packages/domain/src/portfolio-read.js'
import { apiFixture } from '../fixtures/api.js'
import { temporaryDatabase } from '../fixtures/database.js'

const sprint = exampleIds('sprint')
const service = exampleIds('service')
const portfolio = exampleIds('portfolio')
const member = (ids: typeof sprint, index: number) => ({
  tenant_id: ids.tenant,
  user_id: ids.people[index]!.id,
  trace_id: randomUUID(),
})

test('Q2-01: concurrent sprint setup is atomic, keeps backlog edits and the next smoke number', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  const password = randomUUID()
  const create = () => seedExample(db, config, 'sprint', password)
  const both = await Promise.all([create(), create()])
  assert.deepEqual(both.map((r) => r.created).sort(), [false, true])
  await seedSmoke(db, config, password)
  await seedIssues(db, config)
  const lead = member(sprint, 0)
  const events = await asMember(db, lead, async (tx, ctx) => {
    const cards = await Promise.all([1, 2, 3, 4, 5].map((n) => getIssue(tx, ctx, { id: sprint.issue(n) })))
    assert.deepEqual(
      cards.map((i) => [i.key, i.status.code, i.points]),
      [
        ['CART-1', 'DOING', 5],
        ['CART-2', 'TODO', 3],
        ['CART-3', 'REVIEW', 2],
        ['CART-4', 'TODO', 3],
        ['CART-5', 'TODO', 5],
      ],
    )
    const rows = await tx
      .selectFrom('sprints as s')
      .innerJoin('sprint_memberships as m', 'm.sprint_id', 's.id')
      .select(['s.state', 'm.issue_id'])
      .where('m.left_at', 'is', null)
      .orderBy('m.issue_id')
      .execute()
    assert.deepEqual(
      rows,
      [1, 2, 3, 4].map((n) => ({ state: n === 4 ? 'PLANNED' : 'ACTIVE', issue_id: sprint.issue(n) })),
    )
    const last = cards[4]!
    await editIssue(tx, ctx, last.id, { summary: 'Выбрать доставку для другого города' }, last.version)
    return tx.selectFrom('outbox_events').select('id').orderBy('id').execute()
  })
  assert.equal((await create()).created, false)
  await asMember(db, member(sprint, 2), async (tx, ctx) => {
    const last = await getIssue(tx, ctx, { id: sprint.issue(5) })
    assert.equal(last.summary, 'Выбрать доставку для другого города')
    assert.deepEqual(await tx.selectFrom('outbox_events').select('id').orderBy('id').execute(), events)
  })
  await withTenant(db, smoke.north, async (tx) => {
    const shop = await tx
      .selectFrom('projects')
      .select('next_number')
      .where('key', '=', 'SHOP')
      .executeTakeFirstOrThrow()
    assert.equal(Number(shop.next_number), 42)
    assert.equal(
      await tx.selectFrom('issues').select('id').where('id', '=', sprint.issue(5)).executeTakeFirst(),
      undefined,
    )
  })
})

test('Q2-01: service customers see their own requests and only the public exchange', async (t) => {
  const f = await apiFixture(t, { seed: false })
  await seedExample(f.db, f.config, 'service', f.password)
  const login = async (i: number) => {
    const user = await f.login(service.people[i]!.email)
    assert.deepEqual(
      user.me!.tenants.map((org) => org.slug),
      [service.slug],
    )
    user.tenant = service.tenant
    return user
  }
  const agent = await login(1),
    customer = await login(2),
    other = await login(3)
  const path = '/portal/help/requests'
  const list = await customer.send(path)
  assert.equal(list.statusCode, 200, list.body)
  assert.equal(list.json().data.length, 1)
  const first = list.json().data[0].id
  const second = (await other.send(path)).json().data
  assert.equal(second.length, 1)
  assert.notEqual(second[0].id, first)
  const card = await customer.send(path + '/' + first)
  const item = portalRequest.parse(card.json())
  assert.equal(item.replies.length, 1)
  assert.match(item.replies[0]!.body, /Подготовим ноутбук/)
  assert.doesNotMatch(list.body + card.body, /резерв техники/)
  assert.equal((await other.send(path + '/' + first)).statusCode, 404)
  assert.equal((await customer.send(path + '/' + second[0].id)).statusCode, 404)
  const staff = agentRequestSchema.parse((await agent.send('/service/requests/' + first)).json())
  assert.equal(staff.can_note, true)
  assert.equal((await customer.send('/issues/' + staff.issue_id)).statusCode, 403)
  const comments = await agent.send('/issues/' + staff.issue_id + '/comments')
  assert.equal(comments.statusCode, 200, comments.body)
  assert.match(comments.body, /резерв техники/)
  assert.deepEqual(
    comments
      .json()
      .data.map((c: { visibility: string }) => c.visibility)
      .sort(),
    ['INTERNAL', 'SHARED'],
  )
  assert.equal((await seedExample(f.db, f.config, 'service', f.password)).created, false)
  assert.deepEqual((await customer.send(path + '/' + first)).json(), item)
})

test('Q2-01: portfolio keeps a pending and a confirmed team decision independently', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  const password = randomUUID()
  for (const name of examples) assert.equal((await seedExample(db, config, name, password)).created, true)
  const [id] = await withTenant(db, portfolio.tenant, async (tx) => {
    assert.deepEqual(await tx.selectFrom('projects').select('key').execute(), [{ key: 'CITY' }])
    return (await tx.selectFrom('program_increments').select('id').execute()).map((r) => r.id)
  })
  assert.ok(id)
  const read = (index: number) => asMember(db, member(portfolio, index), (tx, ctx) => getPeriod(tx, ctx, id))
  const period = await read(0)
  assert.deepEqual(period.epics.map((e) => e.issue_id).sort(), [portfolio.issue(1), portfolio.issue(2)])
  assert.ok(period.epics.every((e) => e.ready))
  assert.deepEqual(period.commitments.map((c) => c.state).sort(), ['CONFIRMED', 'PENDING'])
  for (const index of [1, 2]) {
    const team = await read(index)
    const own = team.commitments.filter((c) => c.can_decide)
    assert.equal(own.length, 1)
    assert.deepEqual(own[0]!.epic_ids, [portfolio.issue(index)])
  }
  assert.equal((await seedExample(db, config, 'portfolio', password)).created, false)
  assert.deepEqual(await read(0), period)
})

test('Q2-01: sample setup refuses production, a different database, and reserved slug collisions', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  const password = randomUUID()
  const url = new URL(config.DATABASE_URL)
  url.pathname = '/other_test'
  await assert.rejects(
    seedExample(db, { ...config, NODE_ENV: 'production', local: false }, 'sprint'),
    /isolated local/,
  )
  await assert.rejects(seedExample(db, { ...config, API_HOST: 'example.test' }, 'service'), /isolated local/)
  await assert.rejects(
    seedExample(db, { ...config, DATABASE_URL: url.href }, 'portfolio', password),
    /does not match/,
  )
  assert.deepEqual(await db.selectFrom('tenants').select('id').execute(), [])
  const id = randomUUID()
  await db.insertInto('tenants').values({ id, slug: service.slug, name: 'Мои данные' }).execute()
  await assert.rejects(seedExample(db, config, 'service', password), /conflict/)
  assert.deepEqual(await db.selectFrom('tenants').select(['id', 'name']).execute(), [
    { id, name: 'Мои данные' },
  ])
  assert.deepEqual(await db.selectFrom('users').select('id').execute(), [])
})
