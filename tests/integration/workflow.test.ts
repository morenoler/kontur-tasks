import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { apiFixture, smoke } from '../fixtures/api.js'
import type { ProjectDetail, IssueDetail, Transition } from '../../packages/contracts/src/types.js'
import type {
  SchemeView,
  WorkflowDraft,
  WorkflowGraph,
  Validation,
} from '../../packages/contracts/src/workflows.js'
import { withTenant } from '../../packages/db/src/index.js'

const post = (body: unknown = {}, version?: number) => ({
  method: 'POST' as const,
  version,
  body,
  key: randomUUID(),
})
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, version, body })
async function setup(t: TestContext, shared = false) {
  const f = await apiFixture(t)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  async function project(key: string, scheme_id?: string) {
    const result = await anna.send(
      '/projects',
      post({
        key,
        kind: 'SOFTWARE',
        template: 'STANDARD',
        name: 'Команда ' + key,
        management_mode: shared ? 'COMPANY' : 'TEAM',
        scheme_id,
      }),
    )
    assert.equal(result.statusCode, 201, result.body)
    return result.json<ProjectDetail>()
  }
  const p = await project('TEST'),
    root = '/schemes/' + p.scheme_id
  const current = async () => {
    const result = await anna.send(root)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<SchemeView>()
  }
  const draft = async (options: Record<string, unknown> = {}) => {
    const cmd = post(options)
    const result = await anna.send(root + '/drafts', cmd)
    assert.equal(result.statusCode, 201, result.body)
    const d = result.json<WorkflowDraft>()
    assert.equal((await anna.send(root + '/drafts', cmd)).json().id, d.id)
    return d
  }
  const create = async (i: number, target = p, extra: Record<string, unknown> = {}) => {
    const result = await anna.send(
      '/projects/' + target.id + '/issues',
      post({ summary: 'Заявка ' + i, type_id: target.types.find((t) => t.code === 'TASK')!.id, ...extra }),
    )
    assert.equal(result.statusCode, 201, result.body)
    return result.json<IssueDetail>()
  }
  const board = async (target = p) =>
    (await anna.send('/boards/' + target.board_id + '?limit=100')).json<{
      columns: { data: IssueDetail[]; count: number }[]
    }>()
  const status = (code: string) => p.statuses.find((s) => s.code === code)!.id
  return { ...f, anna, ivan, p, root, project, current, draft, create, board, status }
}
test('B3-04 B3-06 AC-B3-02: missing status replacement, rollback on the 14th row, atomic switch of 15 cards and new revision rollback', async (t) => {
  const { anna, p, current, create, board, draft, status, adminUrl, db } = await setup(t)
  const old = await current()
  assert.equal(old.revision, 1)
  const items: IssueDetail[] = []
  for (let i = 1; i <= 15; i++) items.push(await create(i))
  const issuePath = '/issues/' + items[0]!.id
  const moves = issuePath + '/transitions'
  const start = (await anna.send(moves)).json().data[0] as Transition
  const d = await draft()
  const path = '/drafts/' + d.id
  assert.deepEqual(d.graph, old.graph)
  assert.equal((await anna.send(path)).json().version, 1)
  const todo = status('TODO'),
    doing = status('DOING')
  const graph: WorkflowGraph = {
    states: d.graph.states
      .filter((s) => s.status_id !== todo)
      .map((s) => ({ ...s, initial: s.status_id === doing })),
    transitions: d.graph.transitions
      .filter((a) => a.from_status_id !== todo && !(a.from_status_id === doing && a.to_status_id === todo))
      .map((a) => (a.to_status_id === todo ? { ...a, to_status_id: doing } : a)),
  }
  const save = await anna.send(path, patch({ graph }))
  assert.equal(save.statusCode, 200, save.body)
  assert.equal((await anna.send(path, patch({ graph }))).statusCode, 412)
  const validation = await anna.send(path + '/validate', post())
  assert.equal(validation.statusCode, 200, validation.body)
  const v = validation.json<Validation>()
  assert.equal(v.valid, false)
  assert.deepEqual(v.missing, [todo])
  assert.equal(v.counts.find((c) => c.status_id === todo)!.count, 15)
  assert.equal(v.projects[0]!.id, p.id)
  assert.equal(v.projects[0]!.types.length, 5)
  assert.equal((await anna.send(path + '/publish', post({}, 2))).statusCode, 422)
  const mapped = await anna.send(
    path,
    patch({ replacements: [{ from_status_id: todo, to_status_id: doing }] }, 2),
  )
  assert.equal(mapped.statusCode, 200, mapped.body)
  assert.equal((await anna.send(path + '/validate', post())).json().valid, true)
  const cmd = post({}, 3)
  const admin = new pg.Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`create sequence migration_row;
    create function fail_at_fourteen() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
    begin if nextval('public.migration_row')=14 then raise exception 'test failure at 14'; end if;return new;end $$;
    create trigger fail_at_fourteen before update of workflow_version_id on public.issues
    for each row execute function fail_at_fourteen()`)
    const result = await anna.send(path + '/publish', cmd)
    assert.equal(result.statusCode, 500, result.body)
    assert.equal(Number((await admin.query('select last_value from migration_row')).rows[0].last_value), 14)
    assert.deepEqual(await current().then((s) => s.graph), old.graph)
    assert.equal((await current()).revision, 1)
    const copy = await board()
    assert.equal(copy.columns[0]!.data.length, 15)
    assert.ok(copy.columns[0]!.data.every((i) => i.version === 1 && i.status.id === todo))
    assert.equal((await anna.send(path)).json().state, 'DRAFT')
    assert.equal((await anna.send(issuePath + '/history')).json().data.length, 1)
    await admin.query('drop trigger fail_at_fourteen on public.issues')
  } finally {
    await admin.end()
  }
  const saved = await anna.send(path + '/publish', cmd)
  assert.equal(saved.statusCode, 200, saved.body)
  const active = saved.json<SchemeView>()
  assert.equal(active.revision, 2)
  assert.equal((await anna.send(path + '/publish', cmd)).json().revision, 2)
  assert.notEqual(active.workflow_version_id, old.workflow_version_id)
  assert.deepEqual((await current()).graph, graph)
  const after = await board()
  assert.equal(after.columns[0]!.count, 0)
  assert.equal(after.columns[1]!.data.length, 15)
  assert.ok(after.columns[1]!.data.every((i) => i.version === 2 && i.status.id === doing))
  const count = await withTenant(db, smoke.north, (tx) =>
    tx
      .selectFrom('outbox_events')
      .where('event_type', '=', 'issue.workflow_changed')
      .select((eb) => eb.fn.countAll().as('n'))
      .executeTakeFirstOrThrow(),
  )
  assert.equal(Number(count.n), 15)
  assert.equal((await anna.send(issuePath + '/history')).json().data.length, 2)
  const stale = await anna.send(moves, post({ transition_id: start.id, fields: {} }, 2))
  assert.equal(stale.statusCode, 409)
  assert.equal(stale.json().code, 'WORKFLOW_CHANGED')
  assert.equal((await anna.send(path, patch({ graph }, 4))).statusCode, 409)
  assert.equal((await create(16)).status.id, doing)
  const back = await draft({ revision: 1 })
  assert.deepEqual(back.graph, old.graph)
  const rolled = await anna.send('/drafts/' + back.id + '/publish', post({}, 1))
  assert.equal(rolled.statusCode, 200, rolled.body)
  assert.equal(rolled.json().revision, 3)
  assert.equal((await create(17)).status.id, todo)
  assert.equal((await anna.send(issuePath)).json().status.id, doing)
})
test('B3-03 B3-04: reject unsafe graph instructions, invalid states and paths, incomplete resolution and conflicting drafts', async (t) => {
  const { anna, draft, current, p, status, root, ivan } = await setup(t)
  const d = await draft(),
    other = await draft()
  const path = '/drafts/' + d.id
  assert.equal((await ivan.send(root)).statusCode, 404)
  assert.equal((await ivan.send(path)).statusCode, 404)
  assert.equal((await ivan.send(path + '/publish', post({}, 1))).statusCode, 404)
  const graph = d.graph
  let version = 1
  async function invalid(changes: Partial<WorkflowGraph>, expected: string) {
    const save = await anna.send(path, patch({ graph: { ...graph, ...changes } }, version))
    assert.equal(save.statusCode, 200, save.body)
    version++
    const check = await anna.send(path + '/validate', post())
    const result = check.json<Validation>()
    assert.equal(result.valid, false)
    assert.ok(
      result.errors.some((e) => e.code === expected),
      check.body,
    )
    assert.equal((await anna.send(path + '/publish', post({}, version))).statusCode, 422)
  }
  const { states, transitions } = graph
  const done = status('DONE')
  await invalid({ states: states.map((s) => ({ ...s, initial: false })) }, 'ONE_INITIAL')
  await invalid({ states: [...states, states[0]!] }, 'DUPLICATE')
  await invalid(
    { states: states.map((s) => (s.status_id === done ? { ...s, column: 'TODO' } : s)) },
    'FINAL_COLUMN',
  )
  await invalid(
    { states: [...states, { status_id: randomUUID(), column: 'TODO', initial: false }] },
    'UNAVAILABLE',
  )
  await invalid(
    { transitions: transitions.filter((a) => a.to_status_id !== status('REVIEW')) },
    'UNREACHABLE',
  )
  await invalid({ transitions: transitions.filter((a) => a.to_status_id !== done) }, 'NO_COMPLETION')
  await invalid({ transitions: transitions.map((a) => ({ ...a, form: {} })) }, 'RESOLUTION_REQUIRED')
  const bad = {
    ...graph,
    transitions: [
      { ...transitions[0], actions: { version: 1, items: [{ op: 'eval', script: 'not allowed' }] } },
    ],
  }
  assert.equal((await anna.send(path, patch({ graph: bad }, version))).statusCode, 422)
  assert.equal((await anna.send(path)).json().version, version)
  assert.equal((await anna.send(path, patch({ graph }, version))).statusCode, 200)
  const success = await anna.send(path + '/publish', post({}, version + 1))
  assert.equal(success.statusCode, 200, success.body)
  assert.equal((await anna.send('/drafts/' + other.id + '/publish', post({}, 1))).statusCode, 409)
  assert.equal((await current()).revision, 2)
  assert.equal((await anna.send('/projects/' + p.id)).json().scheme_revision, 2)
})
test('B3-04 B3-06: publish a shared scheme, create a local copy, attach an existing template through validation', async (t) => {
  const { anna, project, p, current, draft, create, status } = await setup(t, true)
  const shared = await project('ALSO', p.scheme_id)
  const before = await current()
  assert.deepEqual(before.projects.map((p) => p.key).sort(), ['ALSO', 'TEST'])
  const a = await create(1),
    b = await create(2, shared)
  const d = await draft({ template: 'BLANK' })
  const path = '/drafts/' + d.id
  assert.equal(d.graph.states.length, 3)
  const replacements = [{ from_status_id: status('REVIEW'), to_status_id: status('DOING') }]
  assert.equal((await anna.send(path, patch({ replacements }))).statusCode, 200)
  const all = await anna.send(path + '/publish', post({}, 2))
  assert.equal(all.statusCode, 200, all.body)
  for (const item of [a, b]) assert.equal((await anna.send('/issues/' + item.id)).json().version, 2)
  const third = await project('THIRD', p.scheme_id)
  assert.equal(third.scheme_revision, 2)
  assert.equal(third.statuses.length, 3)
  const copy = await draft({ project_id: shared.id, template: 'STANDARD' })
  const copyPath = '/drafts/' + copy.id
  assert.deepEqual(
    (await anna.send(copyPath + '/validate', post())).json().projects.map((row: { id: string }) => row.id),
    [shared.id],
  )
  const published = await anna.send(copyPath + '/publish', post({}, 1))
  assert.equal(published.statusCode, 200, published.body)
  const own = published.json<SchemeView>()
  assert.equal(own.management_mode, 'TEAM')
  assert.notEqual(own.id, p.scheme_id)
  assert.equal((await current()).projects.length, 2)
  assert.equal((await anna.send('/issues/' + a.id)).json().version, 2)
  assert.equal((await anna.send('/issues/' + b.id)).json().version, 3)
  assert.equal((await anna.send('/projects/' + shared.id)).json().scheme_id, own.id)
})

test('B3-03 B3-04 B1-05: private drafts, filtered counts and role revocation for a local company copy', async (t) => {
  const { anna, ivan, root, p, create, project } = await setup(t, true)
  const another = await project('HIDDEN', p.scheme_id)
  const u = '/projects/' + p.id
  const admin = { user_id: smoke.anna, role: 'project_admin' }
  const members = [admin, { user_id: smoke.ivan, role: 'project_admin' }]
  const grant = await anna.send(u + '/members', { method: 'PUT', version: p.version, body: { members } })
  assert.equal(grant.statusCode, 200, grant.body)
  const level = await anna.send(
    u + '/security-levels',
    post({ name: 'Только автор', members: [{ user_id: smoke.anna }] }),
  )
  assert.equal(level.statusCode, 201, level.body)
  const visible = await create(1)
  const hidden = await create(2, p, { security_level_id: level.json().id })
  const local = root + '?project_id=' + p.id
  assert.equal((await ivan.send(root)).statusCode, 404)
  const view = await ivan.send(local)
  assert.equal(view.statusCode, 200, view.body)
  assert.ok(!view.body.includes(another.id))
  assert.equal(view.json().local_only, true)
  const body = post({ project_id: p.id })
  const own = await ivan.send(root + '/drafts', body)
  assert.equal(own.statusCode, 201, own.body)
  const path = '/drafts/' + own.json().id
  assert.equal((await anna.send(path)).statusCode, 404)
  const preview = await ivan.send(path + '/validate', post())
  assert.equal(preview.statusCode, 200, preview.body)
  assert.ok(!preview.body.includes(hidden.id))
  assert.equal(preview.json<Validation>().counts.find((c) => c.status_id === visible.status.id)!.count, 1)
  const drop = await anna.send(u + '/members', {
    method: 'PUT',
    version: grant.json().version,
    body: { members: [admin] },
  })
  assert.equal(drop.statusCode, 200, drop.body)
  for (const result of [
    await ivan.send(path),
    await ivan.send(path + '/publish', post({}, 1)),
    await ivan.send(root + '/drafts', body),
  ])
    assert.equal(result.statusCode, 404)
})

test('B3-04 B3-06: replacing an active state with a completion requires a real resolution and a reverse mapping to reopen', async (t) => {
  const { anna, p, draft, create, status, root } = await setup(t)
  const first = await create(1)
  const todo = status('TODO'),
    done = status('DONE')
  const d = await draft({ template: 'CLASSIC' })
  const path = '/drafts/' + d.id
  const target = d.graph.states.find((s) => s.column === 'DONE')!.status_id
  const initial = d.graph.states.find((s) => s.initial)!.status_id
  const replacements = p.statuses.map((s) => ({
    from_status_id: s.id,
    to_status_id: s.id === todo || s.id === done ? target : initial,
  }))
  assert.equal((await anna.send(path, patch({ replacements }))).statusCode, 200)
  assert.equal((await anna.send(path + '/validate', post())).json().errors[0].code, 'RESOLUTION_REQUIRED')
  const resolution_id = p.resolutions.find((r) => r.code === 'FIXED')!.id
  const rules = replacements.map((r) => (r.from_status_id === todo ? { ...r, resolution_id } : r))
  assert.equal((await anna.send(path, patch({ replacements: rules }, 2))).statusCode, 200)
  const saved = await anna.send(path + '/publish', post({}, 3))
  assert.equal(saved.statusCode, 200, saved.body)
  const issue = '/issues/' + first.id
  const closed = (await anna.send(issue)).json<IssueDetail>()
  assert.equal(closed.status.id, target)
  assert.equal(closed.resolution_id, resolution_id)
  assert.ok(closed.resolved_at)
  const old = await draft({ revision: 1 })
  const back = '/drafts/' + old.id
  assert.equal((await anna.send(back + '/publish', post({}, 1))).statusCode, 422)
  const reverse = d.graph.states.map((s) => ({ from_status_id: s.status_id, to_status_id: todo }))
  await anna.send(back, patch({ replacements: reverse }))
  assert.equal((await anna.send(back + '/publish', post({}, 2))).statusCode, 200)
  const reopened = (await anna.send(issue)).json<IssueDetail>()
  assert.equal(reopened.status.id, todo)
  assert.equal(reopened.resolution_id, null)
  assert.equal(reopened.resolved_at, null)
  const close = await draft()
  assert.equal((await anna.send('/drafts/' + close.id + '/discard', post({}, 1))).json().state, 'DISCARDED')
  assert.equal((await anna.send('/drafts/' + close.id + '/publish', post({}, 2))).statusCode, 409)
  assert.equal((await anna.send(root + '/drafts', post({ revision: 999 }))).statusCode, 404)
  assert.equal(
    (await anna.send(root + '/drafts', post({ revision: 1, template: 'STANDARD' }))).statusCode,
    422,
  )
})
