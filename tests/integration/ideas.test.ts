import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Idea, IdeaEvent, IdeaLink } from '../../packages/contracts/src/ideas.js'
import type { DiscoveryConfig, IdeaField } from '../../packages/contracts/src/discovery.js'
import type { Page } from '../../packages/contracts/src/client.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { smoke } from '../fixtures/api.js'
import { ideaFixture, ideaInput, ideaPath } from '../fixtures/ideas.js'
import { creator, contributor, discoveryProject } from '../fixtures/discovery.js'
import { call, post, put, patch } from '../fixtures/service-wire.js'

test('S4-01 S4-02 S4-03 AC-S4-01 AC-S4-03: RICE 200,00, один голос на участника, отдельный допуск к созданию и текущие права', async (t) => {
  const f = await ideaFixture(t)
  const { admin, writer, reader, list, input } = f
  const cmd = post(input)
  const res = await admin.send(list, cmd)
  assert.equal(res.statusCode, 201, res.body)
  const idea = res.json<Idea>()
  const path = ideaPath(idea.id)
  assert.equal(res.headers.location, '/api/v1/tenants/' + smoke.north + path)
  assert.equal(res.headers.etag, '"1"')
  assert.deepEqual([idea.rice, idea.rice_display, idea.stage, idea.version], [200, '200.00', 'NEW', 1])
  assert.deepEqual(await call(admin, list, cmd, 201), idea)
  assert.deepEqual(await call(writer, path), idea)
  await call(writer, list, cmd, 403)
  await call(writer, path, patch({ rank_value: 0 }), 403)
  await call(reader, path + '/vote', put({ voted: true }), 403)
  await call(writer, path + '/vote', { ...put({ voted: true }), version: undefined }, 428)
  const vote = put({ voted: true })
  const once = await call<Idea>(writer, path + '/vote', vote)
  assert.equal(once.votes, 1)
  assert.equal(once.voted, true)
  assert.deepEqual(await call(writer, path + '/vote', vote), once)
  assert.deepEqual(await call(writer, path + '/vote', put({ voted: true }, once.version)), once)
  assert.equal((await call<Idea>(reader, path)).voted, false)
  const removed = await call<Idea>(writer, path + '/vote', put({ voted: false }, once.version))
  assert.equal(removed.votes, 0)
  let version = removed.version
  for (const kind of ['COMMENT', 'OBSERVATION']) {
    const next = await call<Idea>(
      writer,
      path + '/notes',
      post({ body: 'Комментарий ' + kind, kind }, version),
    )
    version = next.version
  }
  const recent = await call<Page<IdeaEvent>>(reader, path + '/events?limit=1')
  assert.equal(recent.data[0]!.action, 'observed')
  assert.equal(recent.data[0]!.actor?.id, smoke.ivan)
  const earlier = await call<Page<IdeaEvent>>(reader, path + '/events?limit=1&cursor=' + recent.next_cursor)
  assert.equal(earlier.data[0]!.action, 'commented')
  const config = await f.configure(
    { ...f.settings, grants: [creator, { ...contributor, allow_create: true }] },
    f.config.version,
  )
  const newIdea = await f.create({ title: 'Вторая идея' }, writer)
  await call(writer, ideaPath(newIdea.id), patch({ title: 'Изменение' }), 403)
  await f.configure({ ...f.settings, grants: [creator] }, config.version)
  await call(writer, path + '/vote', vote, 403)
  await call(writer, list, cmd, 403)
  await call(admin, ideaPath(randomUUID()), {}, 404)
  await call(admin, ideaPath(randomUUID()) + '/events', {}, 404)
})

test('S4-03 AC-S4-01: сортировка до округления, устойчивые равенства, пропуски, независимый приоритет и единая шкала с видимыми проектами', async (t) => {
  const f = await ideaFixture(t)
  const { create, list, admin, writer, reader } = f
  const a = await create({ effort: 3.000001, start_date: '2027-04-01', rank_value: 1 })
  const b = await create({ start_date: '2027-02-01', rank_value: 2 })
  const c = await create({ end_date: '2027-04-01', rank_value: 1 })
  const d = await create({ reach: null, rank_value: 0 })
  const e = await create({ effort: null, rank_value: 0 })
  const zero = await create({ confidence_pct: 0 })
  assert.ok(a.rice! < b.rice!)
  assert.equal(a.rice_display, b.rice_display)
  assert.equal(zero.rice, 0)
  assert.equal(e.rice, null)
  const pages = async (url: string) => {
    const ids: string[] = []
    let cursor: string | null = null
    do {
      const result: Page<Idea> = await call(reader, url + '&limit=1' + (cursor ? '&cursor=' + cursor : ''))
      ids.push(...result.data.map((r) => r.id))
      cursor = result.next_cursor
      assert.ok(ids.length <= 6)
    } while (cursor)
    return ids
  }
  assert.deepEqual(await pages(list + '?ordering=RICE'), [
    ...[b.id, c.id].sort(),
    a.id,
    zero.id,
    ...[d.id, e.id].sort(),
  ])
  assert.deepEqual(await pages(list + '?ordering=MANUAL'), [
    ...[d.id, e.id].sort(),
    ...[a.id, c.id].sort(),
    b.id,
    zero.id,
  ])
  const ordered = [b.id, a.id, ...[c.id, d.id, e.id, zero.id].sort()]
  assert.deepEqual(await pages(list + '?ordering=DATE'), ordered)
  const filtered = list + '?type_id=' + a.type_id + '&stage=NEW&q=' + encodeURIComponent('ПОКУПАТЕЛЕЙ')
  assert.equal((await call<Page<Idea>>(reader, filtered)).data.length, 6)
  const other = await call<ProjectDetail>(admin, '/projects', post(discoveryProject('NEW')), 201)
  const config = await call<DiscoveryConfig>(admin, '/projects/' + other.id + '/discovery')
  const external = await call<Idea>(
    admin,
    '/projects/' + other.id + '/ideas',
    post({ ...ideaInput(config.types[0]!.id), start_date: '2027-01-01' }),
    201,
  )
  const both = '/discovery/timeline?projects=' + [f.project.id, other.id].join(',')
  assert.deepEqual(await pages(both), ordered)
  assert.deepEqual(
    (await call<Page<Idea>>(admin, both)).data.map((x) => x.id),
    [external.id, ...ordered],
  )
  await call(writer, ideaPath(external.id), {}, 404)
  await call(admin, both + ',' + other.id, {}, 422)
  for (const invalid of [
    { effort: 0 },
    { confidence_pct: 101 },
    { impact: 0.4 },
    { reach: 0.1 },
    { effort: 1.0000001 },
    { reach: -1 },
  ])
    await call(admin, list, post({ ...f.input, ...invalid }), 422)
  await call(admin, ideaPath(a.id), patch({ effort: 0 }), 422)
  const edited = await call<Idea>(
    admin,
    ideaPath(a.id),
    patch({ effort: null, start_date: null, rank_value: 200 }),
  )
  assert.deepEqual([edited.rice, edited.start_date, edited.rank_value, edited.reach], [null, null, 200, 400])
})

test('S4-02: новые и прежние значения полей подчинены схеме, ноль и false не считаются пропусками', async (t) => {
  const f = await ideaFixture(t)
  const { admin, settings, root, configure, list, input } = f
  const fields: IdeaField[] = (['TEXT', 'NUMBER', 'DATE', 'BOOLEAN', 'CHOICE'] as const).map((kind) => ({
    key: kind.toLowerCase(),
    kind,
    name: kind,
    options: kind === 'CHOICE' ? ['Лето', 'Зима'] : [],
    required: kind === 'NUMBER',
  }))
  const config = await configure({ ...settings, fields }, f.config.version)
  const valid = { number: 0, boolean: false, date: '2028-02-29', choice: 'Лето', text: 'Магазин' }
  for (const bad of [
    { number: null },
    { unknown: 1 },
    { number: '1' },
    { date: '2027-02-29' },
    { choice: 'Июнь' },
    { boolean: 'no' },
  ])
    await call(admin, list, post({ ...input, fields: { ...valid, ...bad } }), 422)
  await call(admin, list, post({ ...input, owner_id: smoke.owner }), 422)
  await call(admin, list, post({ ...input, type_id: randomUUID() }), 422)
  const item = await f.create({ fields: valid })
  assert.deepEqual(item.fields, valid)
  const required = { ...fields[0]!, key: 'missing', required: true }
  for (const changed of [
    [],
    [...fields, required],
    fields.map((f) => (f.kind === 'CHOICE' ? { ...f, options: ['Зима'] } : f)),
  ])
    await call(admin, root, put({ ...settings, fields: changed }, config.version), 422)
  const path = ideaPath(item.id)
  await call(admin, path, patch({ owner_id: smoke.pavel }), 422)
  await call(admin, path, patch({ type_id: randomUUID() }), 422)
  const edited = await call<Idea>(admin, path, patch({ fields: { choice: null, text: 'Киоск' } }))
  assert.deepEqual(edited.fields, { number: 0, boolean: false, date: valid.date, text: 'Киоск' })
  await configure({ ...settings, fields: fields.slice(0, 4) }, config.version)
  assert.deepEqual(await call(admin, path), edited)
})

test('S4-02: одновременные противоположные связи и длинные циклы запрещены, ссылка удаляется по версии', async (t) => {
  const f = await ideaFixture(t)
  const a = await f.create(),
    b = await f.create(),
    c = await f.create()
  const connect = (from: Idea, to: Idea, expected = 200) =>
    call<Idea>(f.admin, ideaPath(from.id) + '/links', post({ solution_id: to.id }, from.version), expected)
  await connect(a, a, 422)
  await connect(a, { ...b, id: randomUUID() }, 404)
  const result = await Promise.all(
    [a, b].map((item, i) =>
      f.admin.send(ideaPath(item.id) + '/links', post({ solution_id: i ? a.id : b.id }, 1)),
    ),
  )
  assert.deepEqual(result.map((r) => r.statusCode).sort(), [200, 422])
  const [first, last] = result[0]!.statusCode === 200 ? ([a, b] as const) : ([b, a] as const)
  const source = await call<Idea>(f.admin, ideaPath(first.id))
  assert.equal((await connect(source, last)).version, source.version)
  const middle = await connect(last, c)
  await connect(c, source, 422)
  const url = ideaPath(last.id) + '/links'
  const links = await call<Page<IdeaLink>>(f.reader, url + '?limit=1')
  const more = await call<Page<IdeaLink>>(f.reader, url + '?limit=1&cursor=' + links.next_cursor)
  assert.deepEqual([...links.data, ...more.data].map((x) => x.direction).sort(), ['PROBLEM', 'SOLUTION'])
  const target = url + '/' + c.id
  assert.equal((await f.admin.send(target, { method: 'DELETE', version: middle.version })).statusCode, 204)
  await call(f.admin, target, { method: 'DELETE', version: middle.version + 1 }, 404)
  await connect(c, source)
})
