import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { sql } from 'kysely'
import { withTenant, type Tx } from '../../packages/db/src/index.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { seedIssues } from '../../packages/db/src/seed-issues.js'
import { smokeProjects } from '../../packages/db/src/seed-projects.js'
import { searchFixture, searchNow, seedSearch } from '../../packages/db/src/seed-search.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import { createProject } from '../../packages/domain/src/projects.js'
import { createIssue, recordIssueChange } from '../../packages/domain/src/issues.js'
import {
  createFilter,
  deleteFilter,
  getFilter,
  listFilters,
  updateFilter,
} from '../../packages/domain/src/filters.js'
import { quickJql, searchFields } from '../../packages/domain/src/jql.js'
import { searchIssues, type SearchInput } from '../../packages/domain/src/search.js'
import { temporaryDatabase } from '../fixtures/database.js'

const now = new Date(searchNow)
const all = 'project = SHOP'

async function prepare(t: TestContext) {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const { db, config } = cluster
  await seedSearch(db, config, randomBytes(24).toString('base64url'))
  const secret = config.SESSION_SECRET
  function run<T>(
    fn: (tx: Tx, ctx: Context) => Promise<T>,
    user: string = smoke.anna,
    tenant: string = smoke.north,
  ) {
    return asMember(db, { user_id: user, tenant_id: tenant, trace_id: randomUUID() }, fn)
  }
  const find = (jql: string, input: Partial<SearchInput> = {}, user?: string, tenant?: string) =>
    run((tx, ctx) => searchIssues(tx, ctx, secret, { jql, fields: ['key'], ...input }, now), user, tenant)
  const keys = async (jql: string) => (await find(jql)).data.map((r) => r.key)
  return { db, secret, run, find, keys }
}

test('Q2-01 AC-W4-01: isolated search fixture preserves edits and its two historical status changes', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  const password = randomBytes(24).toString('base64url')
  await Promise.all([seedSearch(db, config, password), seedSearch(db, config, password)])
  await withTenant(db, smoke.north, async (tx) => {
    const records = await tx
      .selectFrom('issues')
      .select(['id', 'key', 'version', 'due_date', 'assignee_id', 'resolution_id'])
      .orderBy('key')
      .execute()
    assert.deepEqual(records, [
      {
        id: searchFixture['SHOP-42'],
        key: 'SHOP-42',
        version: '2',
        due_date: '2026-03-09',
        assignee_id: smoke.anna,
        resolution_id: null,
      },
      {
        id: searchFixture['SHOP-43'],
        key: 'SHOP-43',
        version: '1',
        due_date: '2026-03-10',
        assignee_id: null,
        resolution_id: null,
      },
      {
        id: searchFixture['SHOP-44'],
        key: 'SHOP-44',
        version: '2',
        due_date: '2026-03-08',
        assignee_id: smoke.ivan,
        resolution_id: smokeProjects.fixed,
      },
    ])
    const history = await tx
      .selectFrom('issue_changes')
      .select(['issue_id', 'occurred_at'])
      .where('kind', '=', 'issue.transitioned')
      .orderBy('occurred_at')
      .execute()
    assert.deepEqual(history, [
      { issue_id: searchFixture['SHOP-44'], occurred_at: new Date('2026-03-01T12:00:00Z') },
      { issue_id: searchFixture['SHOP-42'], occurred_at: new Date('2026-03-09T12:00:00Z') },
    ])
    await tx.updateTable('issues').set({ summary: 'Свой вариант' }).where('key', '=', 'SHOP-43').execute()
  })
  await seedSearch(db, config, password)
  await assert.rejects(seedSmoke(db, config, password), /conflict with the smoke fixture/)
  await withTenant(db, smoke.north, async (tx) => {
    const item = await tx
      .selectFrom('issues')
      .select('summary')
      .where('key', '=', 'SHOP-43')
      .executeTakeFirstOrThrow()
    assert.equal(item.summary, 'Свой вариант')
    assert.equal((await tx.selectFrom('issue_changes').select('id').execute()).length, 5)
  })
})

test('Q2-01: search cannot claim the reserved smoke number or modify a production profile', async (t) => {
  const { db, config, close } = await temporaryDatabase()
  t.after(close)
  const password = randomBytes(24).toString('base64url')
  await assert.rejects(seedSearch(db, { ...config, NODE_ENV: 'production' }, password), /isolated local/)
  await seedSmoke(db, config, password)
  await seedIssues(db, config)
  await assert.rejects(seedSearch(db, config, password), /conflict with the search fixture/)
  await withTenant(db, smoke.north, async (tx) => {
    const row = await tx
      .selectFrom('projects')
      .select('next_number')
      .where('id', '=', smokeProjects.north)
      .executeTakeFirstOrThrow()
    assert.equal(Number(row.next_number), 42)
    assert.deepEqual(await tx.selectFrom('issues').select('id').execute(), [])
  })
})

test('AC-W4-01 W4-02 W4-03: first three M1 examples with Anna in UTC on 2026-03-10', async (t) => {
  const { keys } = await prepare(t)
  assert.deepEqual(
    await keys('project = SHOP AND assignee = currentUser() AND statusCategory != Done ORDER BY due ASC'),
    ['SHOP-42'],
  )
  assert.deepEqual(await keys('project = SHOP AND due < startOfDay() AND statusCategory != Done'), [
    'SHOP-42',
  ])
  const third = await keys('project = SHOP AND (assignee != currentUser() OR assignee IS EMPTY)')
  assert.deepEqual(new Set(third), new Set(['SHOP-43', 'SHOP-44']))
  assert.deepEqual(await keys('assignee != currentUser()'), ['SHOP-44'])
  assert.deepEqual(await keys('parent = SHOP-42'), ['SHOP-43'])
  assert.deepEqual(await keys('resolution IS NOT EMPTY'), ['SHOP-44'])
})

test('W4-01 W4-03 Q2-03: field projection and literal quick search never expose hidden rows', async (t) => {
  const { find, keys, run } = await prepare(t)
  assert.deepEqual((await find('shop-42', { fields: [] })).data, [
    { id: searchFixture['SHOP-42'], key: 'SHOP-42', version: 2 },
  ])
  const row = (await find('SHOP-43', { fields: searchFields })).data[0]!
  assert.equal(row.project, 'SHOP')
  assert.equal(row.issue, row.key)
  assert.equal(row.assignee, null)
  assert.equal(row.status?.category, row.statusCategory)
  assert.equal(row.parent?.id, searchFixture['SHOP-42'])
  assert.equal(row.reporter?.id, smoke.anna)
  assert.equal(row.priority?.code, 'LOW')
  assert.equal(row.resolution, null)
  assert.equal(row.due, '2026-03-10')
  assert.equal(Date.parse(row.updated!), Date.parse(row.created!))
  assert.equal(Date.parse(row.created!), Date.parse('2026-03-09T22:00:00Z'))
  assert.deepEqual(Object.keys(row).sort(), [...searchFields, 'version'].sort())
  assert.deepEqual(await keys(quickJql('платёж')), ['SHOP-43', 'SHOP-42'])
  await run(async (tx, ctx) => {
    await tx.updateTable('issues').set({ summary: 'Платёж 100%_!' }).where('key', '=', 'SHOP-42').execute()
    await tx.updateTable('issues').set({ summary: 'ПЛАТЁЖ 1000' }).where('key', '=', 'SHOP-43').execute()
    await tx.updateTable('issues').set({ summary: 'Ответ "готов"' }).where('key', '=', 'SHOP-44').execute()
    for (const hidden of [{ archived_at: now }, { deleted_at: now }]) {
      const item = await createIssue(tx, ctx, smokeProjects.north, {
        type_id: smokeProjects.bug,
        summary: 'Секрет',
      })
      await tx.updateTable('issues').set(hidden).where('id', '=', item.id).execute()
    }
  })
  assert.deepEqual(await keys(quickJql('100%_!')), ['SHOP-42'])
  assert.deepEqual(await keys(quickJql('"готов"')), ['SHOP-44'])
  assert.deepEqual(await keys(quickJql("O'Reilly")), [])
  assert.deepEqual(await keys(quickJql('секрет')), [])
  assert.deepEqual((await find(all, {}, smoke.owner)).data, [])
  const south = (await find(all, { fields: ['summary'] }, smoke.pavel, smoke.south)).data
  assert.deepEqual(
    south.map((item) => [item.key, item.summary]),
    [['SHOP-42', 'Заказ в магазине South']],
  )
  assert.notEqual(south[0]!.id, searchFixture['SHOP-42'])
  await assert.rejects(find(all, { fields: ['description'] }), { code: 'VALIDATION_ERROR' })
})

test('W4-03: typed dictionary values, code precedence, ambiguity and priority ranks', async (t) => {
  const { db, keys } = await prepare(t)
  assert.deepEqual(await keys('type = Bug AND status = "В работе"'), ['SHOP-42'])
  assert.deepEqual(await keys('type = "' + smokeProjects.bug + '"'), ['SHOP-42', 'SHOP-44'])
  assert.deepEqual(await keys('resolution = Fixed'), ['SHOP-44'])
  assert.deepEqual(await keys('priority >= "Высокий"'), ['SHOP-42'])
  assert.deepEqual(await keys('priority = "Средний"'), ['SHOP-44'])
  assert.deepEqual(await keys('priority = "Обычный"'), ['SHOP-44'])
  assert.deepEqual(await keys('priority < HIGH ORDER BY priority DESC'), ['SHOP-44', 'SHOP-43'])
  assert.deepEqual(await keys('assignee = "' + smoke.ivan + '"'), ['SHOP-44'])
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('statuses').set({ name: 'DONE' }).where('code', '=', 'DOING').execute()
    await tx
      .updateTable('statuses')
      .set({ name_en: 'Ambiguous' })
      .where('code', 'in', ['TODO', 'DONE'])
      .execute()
  })
  assert.deepEqual(await keys('status = done'), ['SHOP-44'])
  await assert.rejects(keys('status = "Ambiguous"'), { code: 'VALIDATION_ERROR' })
  await assert.rejects(keys('type = Unknown'), { code: 'VALIDATION_ERROR' })
})

test('A3-02 W4-03: exact keyset ordering preserves microseconds, ties and NULLS LAST in both directions', async (t) => {
  const { db, find } = await prepare(t)
  await withTenant(db, smoke.north, async (tx) => {
    await tx.updateTable('issues').set({ due_date: null }).where('key', '=', 'SHOP-43').execute()
    await tx
      .updateTable('issues')
      .set({ updated_at: sql<Date>`'2026-03-10 12:00:00.001001Z'::timestamptz` })
      .where('key', 'in', ['SHOP-42', 'SHOP-44'])
      .execute()
    await tx
      .updateTable('issues')
      .set({ updated_at: sql<Date>`'2026-03-10 12:00:00.001002Z'::timestamptz` })
      .where('key', '=', 'SHOP-43')
      .execute()
  })
  const collect = async (order: string) => {
    const values: string[] = []
    let cursor: string | undefined
    do {
      const result = await find(all + order, { limit: 1, cursor })
      assert.equal(result.data.length, 1)
      values.push(result.data[0]!.key)
      assert.ok(values.length <= 3, 'cursor did not advance')
      assert.equal(result.has_more, result.next_cursor !== null)
      cursor = result.next_cursor ?? undefined
    } while (cursor)
    return values
  }
  assert.deepEqual(await collect(''), ['SHOP-43', 'SHOP-42', 'SHOP-44'])
  assert.deepEqual(await collect(' ORDER BY due ASC'), ['SHOP-44', 'SHOP-42', 'SHOP-43'])
  assert.deepEqual(await collect(' ORDER BY due DESC'), ['SHOP-42', 'SHOP-44', 'SHOP-43'])
  assert.deepEqual(await collect(' ORDER BY updated ASC, priority DESC'), ['SHOP-42', 'SHOP-44', 'SHOP-43'])
})

test('A3-02 W4-03: relative date is frozen for the cursor and calculated in the caller time zone', async (t) => {
  const { find, run, secret } = await prepare(t)
  const jql = 'due <= startOfDay() ORDER BY due ASC'
  const first = await find(jql, { limit: 1 })
  const cursor = first.next_cursor!
  const input = { jql, fields: ['key'], limit: 1, cursor }
  assert.deepEqual(
    first.data.map((v) => v.key),
    ['SHOP-44'],
  )
  const second = await run((tx, ctx) =>
    searchIssues(tx, ctx, secret, input, new Date('2026-03-01T00:00:00Z')),
  )
  assert.deepEqual(
    second.data.map((v) => v.key),
    ['SHOP-42'],
  )
  const local = await run((tx, ctx) =>
    searchIssues(
      tx,
      { ...ctx, timezone: 'America/Los_Angeles' },
      secret,
      { jql: 'due < startOfDay()', fields: ['key'] },
      new Date('2026-03-10T02:00:00Z'),
    ),
  )
  assert.deepEqual(
    local.data.map((v) => v.key),
    ['SHOP-44'],
  )
  const onDay = await run((tx, ctx) =>
    searchIssues(
      tx,
      { ...ctx, timezone: 'Asia/Tokyo' },
      secret,
      { jql: 'created >= startOfDay()', fields: ['key'] },
      now,
    ),
  )
  assert.deepEqual(
    onDay.data.map((v) => v.key),
    ['SHOP-43'],
  )
  assert.equal((await find('created >= startOfDay()')).data.length, 0)
  for (const change of [{ jql: all }, { fields: ['summary'] }, { limit: 2 }]) {
    await assert.rejects(find(jql, { ...input, ...change }), { code: 'CURSOR_INVALID' })
  }
  await assert.rejects(find(jql, input, smoke.ivan), { code: 'CURSOR_INVALID' })
  await assert.rejects(find(jql, input, smoke.pavel, smoke.south), { code: 'CURSOR_INVALID' })
  await assert.rejects(
    run((tx, ctx) => searchIssues(tx, { ...ctx, timezone: 'Asia/Tokyo' }, secret, input, now)),
    { code: 'CURSOR_INVALID' },
  )
})

test('W4-05 A3-02 A3-03: private filters protect ownership, versions, linked boards and sensitive terms', async (t) => {
  const { run, db, secret } = await prepare(t)
  const body = { name: 'Личные', jql: 'summary ~ "Личный критерий"', columns: ['summary', 'assignee'] }
  const filter = await run((tx, ctx) => createFilter(tx, ctx, body))
  const another = await run((tx, ctx) => createFilter(tx, ctx, body))
  const first = await run((tx, ctx) => listFilters(tx, ctx, secret, { limit: 1 }))
  const second = await run((tx, ctx) =>
    listFilters(tx, ctx, secret, { limit: 1, cursor: first.next_cursor! }),
  )
  assert.deepEqual([first.data[0]!.id, second.data[0]!.id], [filter.id, another.id].sort())
  assert.deepEqual((await run((tx, ctx) => listFilters(tx, ctx, secret), smoke.ivan)).data, [])
  await assert.rejects(
    run((tx, ctx) => getFilter(tx, ctx, filter.id), smoke.owner),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    run((tx, ctx) => updateFilter(tx, ctx, filter.id, { name: 'Other' }, 1), smoke.ivan),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    run((tx, ctx) => deleteFilter(tx, ctx, filter.id, 1), smoke.ivan),
    { code: 'NOT_FOUND' },
  )
  await assert.rejects(
    run((tx, ctx) => createFilter(tx, ctx, { ...body, jql: 'unknown = X' })),
    { code: 'VALIDATION_ERROR' },
  )
  await assert.rejects(
    run((tx, ctx) => updateFilter(tx, ctx, filter.id, { columns: [] }, 1)),
    { code: 'VALIDATION_ERROR' },
  )
  const changed = await run((tx, ctx) => updateFilter(tx, ctx, filter.id, { name: 'Изменённый' }, 1))
  assert.equal(changed.version, 2)
  assert.equal(changed.jql, body.jql)
  await assert.rejects(
    run((tx, ctx) => deleteFilter(tx, ctx, filter.id, 1)),
    { code: 'STALE_VERSION' },
  )
  await withTenant(db, smoke.north, (tx) =>
    sql`UPDATE boards SET project_id=NULL,filter_id=${filter.id}::uuid`.execute(tx),
  )
  await assert.rejects(
    run((tx, ctx) => deleteFilter(tx, ctx, filter.id, 2)),
    { code: 'CONFLICT' },
  )
  await withTenant(db, smoke.north, (tx) =>
    sql`UPDATE boards SET project_id=home_project_id,filter_id=NULL`.execute(tx),
  )
  await run((tx, ctx) => deleteFilter(tx, ctx, filter.id, 2))
  await assert.rejects(
    run((tx, ctx) => getFilter(tx, ctx, filter.id)),
    { code: 'NOT_FOUND' },
  )
  await withTenant(db, smoke.north, async (tx) => {
    const rows = await tx
      .selectFrom('outbox_events')
      .selectAll()
      .where('aggregate_id', '=', filter.id)
      .execute()
    assert.equal(rows.length, 3)
    const audit = await tx.selectFrom('audit_log').selectAll().where('target_id', '=', filter.id).execute()
    assert.equal(audit.length, 3)
    assert.ok(!JSON.stringify([audit, rows]).includes('Личный критерий'))
  })
})

test('W4-05 W4-01: a saved query re-evaluates permissions and the old cursor expires after access is revoked', async (t) => {
  const { run, db, secret } = await prepare(t)
  const saved = await run(
    (tx, ctx) => createFilter(tx, ctx, { name: 'Рабочие', jql: all, columns: ['key'] }),
    smoke.ivan,
  )
  const open = (cursor?: string) =>
    run(async (tx, ctx) => {
      const filter = await getFilter(tx, ctx, saved.id)
      return searchIssues(tx, ctx, secret, { jql: filter.jql, fields: filter.columns, limit: 1, cursor }, now)
    }, smoke.ivan)
  const initial = await open()
  assert.ok(initial.next_cursor)
  await withTenant(db, smoke.north, (tx) =>
    tx.updateTable('project_members').set({ state: 'DISABLED' }).where('user_id', '=', smoke.ivan).execute(),
  )
  await assert.rejects(open(initial.next_cursor), { code: 'CURSOR_INVALID' })
  assert.deepEqual((await open()).data, [])
})

test('W4-02 W4-03 W4-04 AC-W4-01: four M2 examples complement the three baseline queries on the same imported data', async (t) => {
  const { keys } = await prepare(t)
  assert.deepEqual(await keys('project = SHOP AND status CHANGED AFTER -7d'), ['SHOP-42'])
  assert.deepEqual(await keys('project = SHOP AND sprint in openSprints() AND resolution IS EMPTY'), [
    'SHOP-42',
  ])
  assert.deepEqual(await keys('issue in linkedIssues("SHOP-42")'), ['SHOP-43'])
  assert.deepEqual(await keys('project = SHOP AND fixVersion = "2.2" ORDER BY priority DESC'), [
    'SHOP-42',
    'SHOP-43',
  ])
  assert.deepEqual(await keys('issue in linkedIssues("SHOP-43")'), ['SHOP-42'])
  assert.deepEqual(await keys('status CHANGED AFTER -24h'), [])
  assert.deepEqual(await keys('status CHANGED AFTER -25h'), ['SHOP-42'])
  assert.deepEqual(await keys('status WAS TODO AFTER "2026-03-09T12:00:00Z"'), ['SHOP-43'])
  assert.deepEqual(await keys('status WAS DOING AFTER startOfDay()'), ['SHOP-42'])
  assert.deepEqual(await keys('assignee WAS currentUser()'), ['SHOP-42'])
  assert.deepEqual(await keys('assignee CHANGED'), [])
  assert.deepEqual(await keys('sprint not in openSprints()'), ['SHOP-44'])
  assert.deepEqual(await keys('sprint is empty'), ['SHOP-43'])
  assert.deepEqual(await keys('fixVersion not in ("2.2")'), ['SHOP-44'])
  assert.deepEqual(await keys('project in (shop) AND priority IN (HIGH, LOW) ORDER BY priority ASC'), [
    'SHOP-43',
    'SHOP-42',
  ])
})

test('W4-03: multi-selects, empty sets, typed parent and numeric seek use the same accessible rows', async (t) => {
  const { run, keys, find } = await prepare(t)
  const one = searchFixture['SHOP-42'],
    two = searchFixture['SHOP-43']
  const id = await run(async (tx, { tenant_id }) => {
    const project_id = smokeProjects.north
    const { id } = await tx
      .insertInto('components')
      .values({ tenant_id, project_id, name: 'Оплата', lead_id: null })
      .returning('id')
      .executeTakeFirstOrThrow()
    await tx
      .insertInto('issue_components')
      .values({ tenant_id, issue_id: one, project_id, component_id: id, position: 0 })
      .execute()
    await tx
      .insertInto('issue_labels')
      .values([
        { tenant_id, issue_id: one, label: 'Карта' },
        { tenant_id, issue_id: one, label: 'r2' },
        { tenant_id, issue_id: two, label: 'QR' },
      ])
      .execute()
    await tx.updateTable('issues').set({ points: 3.5 }).where('id', '=', one).execute()
    await tx.updateTable('issues').set({ points: 13 }).where('id', '=', two).execute()
    return id
  })
  assert.deepEqual(await keys('component = "ОПЛАТА" and labels in (foo,"карта") and points <= 3.5'), [
    'SHOP-42',
  ])
  assert.deepEqual(await keys('component in ("' + id + '") and labels is not empty'), ['SHOP-42'])
  assert.deepEqual(await keys('labels not in ("КАРТА",xf)'), ['SHOP-43'])
  assert.deepEqual(await keys('labels != "QR"'), ['SHOP-42'])
  assert.deepEqual(await keys('parent in (SHOP-44,"' + one + '") and parent not in (SHOP-43)'), ['SHOP-43'])
  assert.deepEqual(await keys('component is empty and labels is empty'), ['SHOP-44'])
  assert.deepEqual(await keys('points in (13, 3.50) ORDER BY labels DESC'), ['SHOP-42', 'SHOP-43'])
  const jql = 'project = SHOP ORDER BY points asc, component'
  const page: SearchInput = {
    jql,
    fields: ['component', 'labels', 'sprint', 'fixVersion', 'points'],
    limit: 1,
  }
  const first = await find(jql, page)
  assert.deepEqual(first.data, [
    {
      key: 'SHOP-42',
      id: one,
      version: 2,
      component: ['Оплата'],
      labels: ['r2', 'Карта'],
      points: 3.5,
      fixVersion: ['2.2'],
      sprint: ['SHOP · 2026-03-09'],
    },
  ])
  const second = await find(jql, { ...page, cursor: first.next_cursor! })
  assert.deepEqual(
    second.data.map((x) => x.key),
    ['SHOP-43'],
  )
  const third = await find(jql, { ...page, cursor: second.next_cursor! })
  assert.deepEqual(
    third.data.map((x) => x.key),
    ['SHOP-44'],
  )
  assert.equal(third.has_more, false)
  assert.deepEqual(await keys('sprint = "SHOP · 2026-03-09"'), ['SHOP-42'])
  await assert.rejects(keys('component = Other'), { code: 'VALIDATION_ERROR' })
})

test('W4-03 W4-04: ambiguity is resolved per visible project and hidden anchors cannot broaden NOT IN', async (t) => {
  const { run, keys, find } = await prepare(t)
  const id = await run(async (tx, ctx) => {
    const project = await createProject(tx, ctx, {
      key: 'OTHER',
      name: 'Другой',
      kind: 'SOFTWARE',
      template: 'STANDARD',
    })
    const { id } = await tx
      .insertInto('releases')
      .values({ tenant_id: ctx.tenant_id, project_id: project.id, name: '2.2' })
      .returning('id')
      .executeTakeFirstOrThrow()
    return id
  })
  await assert.rejects(keys('fixVersion = "2.2"'), { code: 'VALIDATION_ERROR' })
  await assert.rejects(keys('project=SHOP or fixVersion="2.2"'), { code: 'VALIDATION_ERROR' })
  assert.deepEqual(await keys('project=SHOP and (fixVersion="2.2" or issue=SHOP-50) order by issue'), [
    'SHOP-42',
    'SHOP-43',
  ])
  assert.deepEqual(await keys('fixVersion="' + id + '"'), [])
  assert.deepEqual((await find('fixVersion="2.2"', {}, smoke.ivan)).data.length, 2)
  await assert.rejects(find('fixVersion="' + id + '"', {}, smoke.ivan), { code: 'VALIDATION_ERROR' })
  assert.deepEqual(await keys('issue not in linkedIssues("SHOP-42") order by issue'), ['SHOP-42', 'SHOP-44'])
  await run(async (tx) => {
    await tx.updateTable('issues').set({ archived_at: now }).where('key', '=', 'SHOP-43').execute()
  })
  assert.deepEqual(await keys('issue in linkedIssues("SHOP-43")'), [])
  assert.deepEqual(await keys('issue not in linkedIssues("SHOP-43")'), [])
})

test('W4-04: assignee intervals use actual changes, including nulls, excluding edits after the cursor instant', async (t) => {
  const { run, keys } = await prepare(t)
  await run(async (tx, ctx) => {
    let prior: string | null = smoke.anna
    for (const [version, assignee_id, instant] of [
      [3, smoke.anna, '2026-03-09T13:00:00Z'],
      [4, null, '2026-03-09T14:00:00Z'],
      [5, smoke.ivan, '2026-03-09T23:30:00Z'],
      [6, smoke.anna, '2026-03-10T12:00:01Z'],
    ] as const) {
      const row = await tx
        .updateTable('issues')
        .set({ version, assignee_id })
        .where('key', '=', 'SHOP-42')
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow()
      await recordIssueChange(
        tx,
        ctx,
        row,
        'issue.updated',
        { assignee_id: prior },
        { assignee_id },
        {},
        new Date(instant),
      )
      prior = assignee_id
    }
  })
  assert.deepEqual(await keys('assignee changed'), ['SHOP-42'])
  assert.deepEqual(await keys('assignee changed after startOfDay()'), [])
  assert.deepEqual(await keys('assignee was currentUser() after -22h'), [])
  assert.deepEqual(await keys('assignee was currentUser() after -23h'), ['SHOP-42'])
  assert.deepEqual(await keys('assignee was "' + smoke.ivan + '" after -1h order by issue'), [
    'SHOP-42',
    'SHOP-44',
  ])
  assert.deepEqual(await keys('assignee was "' + smoke.ivan + '" after "2026-03-10T12:00:00Z"'), [])
})
