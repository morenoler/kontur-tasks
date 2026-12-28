import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { sql } from 'kysely'
import { withTenant } from '../../packages/db/src/index.js'
import { smoke } from '../fixtures/api.js'
import { members, patch, post, project, setup, start } from '../fixtures/sprints.js'

const trash = (version = 1) => ({ method: 'DELETE' as const, version, key: randomUUID() })
const send = (version = 1) => post(undefined, version)
const url = (row: { id: string }) => '/issues/' + row.id
const archive = project + '/lifecycle?state=ARCHIVED'
const bin = project + '/lifecycle?state=TRASH'

test('W5-05: independent archive lineage survives project archive, trash and grouped restoration', async (t) => {
  const { anna, ivan, add, child, info, db } = await setup(t)
  const parent = await add('Пакет документов')
  const sub = () => add('Приложение', null, { type_id: child, parent_id: parent.id })
  const previous = await sub(),
    dependent = await sub(),
    removed = await sub()
  const root = url(parent)
  assert.equal((await ivan.send(archive)).statusCode, 403)
  assert.equal((await ivan.send(root, trash())).statusCode, 403)
  assert.equal((await anna.send(root + '/unarchive', send())).statusCode, 409)
  assert.equal((await anna.send(root + '/archive', send(4))).statusCode, 412)
  assert.equal((await anna.send(url(previous) + '/archive', send())).statusCode, 200)
  assert.equal((await anna.send(url(removed), trash())).statusCode, 200)
  const request = send()
  const saved = await anna.send(root + '/archive', request)
  assert.equal(saved.statusCode, 200, saved.body)
  assert.equal(saved.json().changed_count, 2)
  assert.deepEqual((await anna.send(root + '/archive', request)).json(), saved.json())
  assert.equal((await anna.send(url(dependent) + '/unarchive', send(2))).statusCode, 409)
  assert.equal((await anna.send(url(dependent), trash(2))).statusCode, 409)
  assert.equal((await anna.send(root, patch({ summary: 'Правка' }, 2))).statusCode, 409)
  assert.ok((await anna.send(root)).json().archived_at)
  const page = (await anna.send(archive + '&limit=2')).json()
  assert.equal(page.has_more, true)
  const last = (await anna.send(archive + '&limit=2&cursor=' + encodeURIComponent(page.next_cursor))).json()
  assert.equal(last.data.length, 1)
  assert.equal(
    (await anna.send(bin + '&limit=2&cursor=' + encodeURIComponent(page.next_cursor))).statusCode,
    409,
  )
  const archived = await anna.send(project + '/archive', send(info.version))
  assert.equal(archived.statusCode, 200, archived.body)
  assert.equal((await anna.send(root + '/unarchive', send(2))).statusCode, 409)
  assert.equal((await anna.send(project + '/restore', send(info.version + 1))).statusCode, 200)
  assert.equal((await anna.send(archive)).json().data.length, 3)
  const command = trash(2)
  const hidden = await anna.send(root, command)
  assert.equal(hidden.statusCode, 200, hidden.body)
  assert.equal(hidden.json().changed_count, 3)
  assert.equal(hidden.json().state, 'TRASH')
  assert.ok(Date.parse(hidden.json().expires_at) > Date.now())
  assert.deepEqual((await anna.send(root, command)).json(), hidden.json())
  assert.equal((await anna.send(root)).statusCode, 404)
  assert.equal((await anna.send('/issues/by-key/' + parent.key)).statusCode, 404)
  assert.equal((await anna.send(url(dependent))).statusCode, 404)
  assert.equal((await anna.send(archive)).json().data.length, 0)
  const list = (await anna.send(bin)).json()
  assert.equal(list.data.length, 4)
  assert.equal(list.data.filter((r: { is_root: boolean }) => r.is_root).length, 2)
  assert.equal((await anna.send(url(dependent) + '/restore', send(3))).statusCode, 409)
  assert.equal((await anna.send(url(removed) + '/restore', send(2))).statusCode, 422)
  const restored = await anna.send(root + '/restore', send(3))
  assert.equal(restored.statusCode, 200, restored.body)
  assert.equal(restored.json().state, 'ARCHIVED')
  assert.equal(restored.json().changed_count, 3)
  assert.equal((await anna.send(root + '/unarchive', send(4))).json().changed_count, 2)
  assert.equal((await anna.send(url(dependent))).json().archived_at, null)
  assert.equal((await anna.send(archive)).json().data[0].id, previous.id)
  assert.equal((await anna.send(bin)).json().data[0].id, removed.id)
  assert.equal((await anna.send(url(removed) + '/restore', send(2))).statusCode, 200)
  const events = await withTenant(db, smoke.north, (tx) =>
    sql<{
      action: string
    }>`select action from public.lifecycle_events where issue_id=${parent.id} order by occurred_at`.execute(
      tx,
    ),
  )
  assert.deepEqual(
    events.rows.map((r) => r.action),
    ['archive', 'delete', 'restore', 'unarchive'],
  )
})

test('W5-05 AC-W5-03: restore at 29 days but never at 720 hours even if the cleaner is offline', async (t) => {
  const { anna, add, db } = await setup(t)
  const row = await add('Финансы')
  const path = url(row)
  const age = async (days: number) =>
    withTenant(db, smoke.north, (tx) =>
      sql`update public.issues set deleted_at=clock_timestamp()-${days}*interval '24 hours' where id=${row.id}`.execute(
        tx,
      ),
    )
  await anna.send(path, trash())
  await age(29)
  assert.equal((await anna.send(bin)).json().data.length, 1)
  assert.equal((await anna.send(path + '/restore', send(2))).statusCode, 200)
  await anna.send(path, trash(3))
  await age(30)
  assert.equal((await anna.send(bin)).json().data.length, 0)
  assert.equal((await anna.send(path + '/restore', send(4))).statusCode, 409)
  assert.equal((await anna.send(path)).statusCode, 404)
})

test('W5-05 P2-01: planned scope records removal, active scope blocks parent and inherited children until explicit removal', async (t) => {
  const { anna, add, child, plan } = await setup(t)
  const parent = await add('В работе', 3)
  const sub = await add('Расчёт', null, { type_id: child, parent_id: parent.id })
  const later = await add('Резерв')
  const sprint = await plan('Сборка')
  assert.equal((await anna.send(sprint + '/members', members([parent.id, later.id]))).statusCode, 200)
  assert.equal((await anna.send(url(later) + '/archive', send())).statusCode, 200)
  const active = await anna.send(sprint + '/start', start(3))
  assert.equal(active.statusCode, 200, active.body)
  for (const issue of [parent, sub]) {
    const r = await anna.send(url(issue), trash())
    assert.equal(r.statusCode, 409, r.body)
    assert.equal(r.json().errors[0].code, 'REMOVE_FROM_ACTIVE_SPRINT')
    assert.equal((await anna.send(url(issue) + '/archive', send())).statusCode, 409)
  }
  assert.equal(
    (await anna.send(sprint + '/members', members([], 4, { remove_ids: [parent.id] }))).statusCode,
    200,
  )
  assert.equal((await anna.send(url(parent), trash())).json().changed_count, 2)
})
