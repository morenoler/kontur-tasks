import assert from 'node:assert/strict'
import { test } from 'node:test'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { withTenant } from '../../packages/db/src/index.js'
import type { AiRequest } from '../../packages/contracts/src/ai-model.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { smoke } from '../fixtures/api.js'
import { aiDesk, agent, edits, byId, approve, sessions } from '../fixtures/ai-session.js'
import { call, post, patch, put } from '../fixtures/service-wire.js'
import { chatAnswer } from '../fixtures/ollama.js'

const project = '/projects/' + p.north
const summary = (...issue_ids: string[]): AiRequest => ({
  mode: 'SUMMARY',
  instruction: 'Составь сводку',
  targets: { project_id: p.north, issue_ids },
})
const restricted = { name: 'Продукт', members: [{ role: 'project_admin' }] }
const permission = { subject: { user_id: smoke.anna }, action: 'ai.restricted', effect: 'ALLOW' }
const draft = { selections: [{ ref: 'F1', quote: 'Первое' }], insufficient: false }

test('X4-02 X4-03 X4-04 AC-Q2-08 AC-X4-01: revoking one of two source issues hides the entire plan, prevents any writes and removes the summary', async (t) => {
  const f = await aiDesk(t)
  const level = await call<{ id: string }>(f.anna, project + '/security-levels', post(restricted), 201)
  const a = await f.add('Первое'),
    b = await f.add('Второе')
  f.answer(edits)
  const work = await f.generate(agent(a.id, b.id), f.ivan)
  assert.ok(work.review, work.failure ?? 'review')
  assert.equal(work.review.diff.length, 2)
  assert.deepEqual(
    work.review.journal.map((s) => s.step),
    ['PLAN', 'READ', 'PROPOSE'],
  )
  f.answer(draft)
  const note = await f.generate(summary(a.id, b.id), f.ivan)
  assert.ok(note.review, note.failure ?? 'summary')
  assert.ok(note.review.warnings.includes('INSUFFICIENT_DATA'))
  assert.ok(note.review.evidence_refs.some((r) => r.issue_key === b.key))
  await call(f.anna, '/issues/' + b.id, patch({ security_level_id: level.id }, b.version))
  for (const job of [work, note]) {
    const hidden = await f.read(job.id, f.ivan)
    assert.equal(hidden.state, 'FAILED')
    assert.equal(hidden.failure, 'ACCESS_CHANGED')
    assert.equal(hidden.review, null)
    assert.equal(hidden.version, job.version + 1)
    assert.deepEqual(await f.read(job.id, f.ivan), hidden)
    assert.doesNotMatch(JSON.stringify(hidden), new RegExp(b.key + '|' + b.id + '|Второе|Первое'))
    await call(f.ivan, byId(job.id) + '/apply', approve(job, [0]), 404)
  }
  assert.equal((await f.issue(a.id)).summary, 'Первое')
  assert.equal((await f.issue(b.id)).summary, 'Второе')
  await call(f.ivan, sessions, post(summary(a.id, b.id)), 404)
  await withTenant(f.db, smoke.north, async (tx) => {
    assert.equal((await tx.selectFrom('ai_approvals').selectAll().execute()).length, 0)
    const rows = await tx.selectFrom('ai_sessions').select(['state', 'request', 'review']).execute()
    assert.equal(rows.length, 2)
    assert.ok(rows.every((row) => row.state === 'FAILED' && !row.request && !row.review))
    const actions = await tx.selectFrom('ai_proposals').select('action').execute()
    assert.ok(actions.length >= 2 && actions.every((row) => row.action === null))
  })
  await f.disable()
  await call(f.ivan, sessions, post(agent(a.id)), 403)
  await call(f.ivan, '/issues/' + a.id, patch({ summary: 'Ручная правка' }, a.version))
  const result = await call<{ data: { id: string }[] }>(
    f.ivan,
    '/search',
    post({ jql: 'summary ~ "Ручная"', fields: ['summary'] }),
  )
  assert.deepEqual(
    result.data.map((r) => r.id),
    [a.id],
  )
  assert.equal(f.peer.calls.length, 2)
})

test('X4-01 X4-04: a project grant AND organisation policy are required for a restricted parent and child, even for administrators', async (t) => {
  const f = await aiDesk(t)
  const level = await call<{ id: string }>(f.anna, project + '/security-levels', post(restricted), 201)
  const a = await f.add('Первое', { security_level_id: level.id })
  const { types } = await call<ProjectDetail>(f.anna, project)
  const child = await f.add('Дочернее', { type_id: types.find((t) => t.level === -1)!.id, parent_id: a.id })
  const other = await f.add('Общее')
  await call(f.anna, sessions, post(summary(a.id)), 403)
  await call(f.anna, project + '/permission-scheme', put({ bindings: [], grants: [permission] }))
  await call(f.anna, sessions, post(summary(child.id)), 403)
  await f.enable({ allow_restricted: true }, 2)
  await call(f.anna, sessions, post(agent(child.id, other.id)), 403)
  await call(f.anna, sessions, post({ ...agent(a.id), commands: ['CREATE'] }), 403)
  assert.equal(f.peer.calls.length, 0)
  f.answer(draft)
  const job = await f.generate(summary(a.id, child.id))
  assert.ok(job.review, job.failure ?? 'summary')
  await call(f.anna, project + '/permission-scheme', put({ bindings: [], grants: [] }, 2))
  assert.equal((await f.read(job.id)).review, null)
  await call(f.anna, byId(job.id) + '/apply', approve(job), 403)
  await call(f.anna, sessions, post(summary(child.id)), 403)
  assert.equal(f.peer.calls.length, 1)
})

test('X4-01 X4-02 X4-04 AC-X4-01: no internal notes, hidden fields, keys or identifiers in inference, only grounded quotes from P5 and visible evidence', async (t) => {
  const f = await aiDesk(t, { field_types: ['SUMMARY', 'SHARED_COMMENTS', 'HISTORY', 'METRICS'] })
  await call(
    f.anna,
    project + '/permission-scheme',
    put({ bindings: [], grants: [{ ...permission, action: 'comment.internal' }] }),
  )
  const a = await f.add('Первое', { description: 'Закрытое описание', points: 413 })
  const path = '/issues/' + a.id + '/comments'
  await call(f.anna, path, post({ visibility: 'SHARED', body: 'Согласован план запуска' }), 201)
  await call(f.anna, path, post({ visibility: 'SHARED', body: 'Пароль: ПриватноеЗначение' }), 201)
  await call(f.anna, path, post({ visibility: 'INTERNAL', body: 'Служебная заметка' }), 201)
  f.reply((packet) => {
    const input = JSON.parse(packet.messages[1].content)
    const facts = input.issues[0].facts as { field: string; ref: string; value: string }[]
    return chatAnswer({
      selections: facts
        .filter((e) => ['SHARED_COMMENTS', 'METRICS'].includes(e.field))
        .map((e) => ({ ref: e.ref, quote: e.value })),
      insufficient: false,
    })
  })
  const job = await f.generate(summary(a.id))
  assert.ok(job.review, job.failure ?? 'summary')
  const packet = JSON.stringify(f.peer.calls[0]!.packet)
  for (const raw of [packet, JSON.stringify(job.review)]) {
    assert.doesNotMatch(
      raw,
      /Закрытое описание|ПриватноеЗначение|Служебная заметка|discard-private-data|test-credential/,
    )
  }
  for (const value of [a.id, a.key, smoke.north, smoke.anna, p.north, '413'])
    assert.ok(!packet.includes('"' + value + '"'))
  assert.match(job.review.text, /Согласован план запуска/)
  assert.match(job.review.text, /OPEN \d+ s/)
  assert.ok(job.review.evidence_refs.some((e) => e.field === 'HISTORY' && e.value === 'CREATED'))
  assert.ok(job.review.warnings.includes('CONTENT_OMITTED'))
  f.answer({ selections: [{ ref: 'F1', quote: 'Выполнено 72 задачи' }], insufficient: false })
  assert.equal((await f.generate(summary(a.id))).failure, 'INVALID_RESPONSE')
  f.answer({ selections: [{ ref: 'F999', quote: 'hidden' }], insufficient: false })
  assert.equal((await f.generate(summary(a.id))).failure, 'INVALID_RESPONSE')
})

test('X4-01 X4-02 X4-03: editing a selected fragment never sends surrounding fields, issue versions and visibility are checked again', async (t) => {
  const f = await aiDesk(t)
  const a = await f.add('Название для себя', { description: 'Личная часть. Вторая фраза. Конец.' })
  const source = { id: a.id, version: a.version }
  const input: AiRequest = {
    mode: 'EDITOR',
    field: 'DESCRIPTION',
    operation: 'REWRITE',
    instruction: 'Уточни текст',
    fragment: 'Вторая фраза.',
    targets: { project_id: p.north, source },
  }
  f.answer({ variants: ['Вторая часть предложения.'] })
  const session = await f.generate(input, f.ivan)
  assert.ok(session.review)
  assert.equal(session.review.evidence_refs.length, 0)
  const data = JSON.parse(f.peer.calls[0]!.packet.messages[1].content)
  assert.equal(data.fragment, input.fragment)
  assert.equal(data.issues, undefined)
  assert.doesNotMatch(JSON.stringify(data), new RegExp(a.id + '|Личная часть|Название для себя'))
  await call(f.anna, '/issues/' + a.id, patch({ description: 'Поздняя правка' }))
  await call(f.ivan, byId(session.id) + '/apply', approve(session), 412)
  await call(f.ivan, sessions, post(input), 412)
  const level = await call<{ id: string }>(f.anna, project + '/security-levels', post(restricted), 201)
  const hidden = await f.add('Назначение', { security_level_id: level.id })
  await call(
    f.anna,
    sessions,
    post({ ...input, targets: { project_id: p.north, source: { id: hidden.id, version: hidden.version } } }),
    403,
  )
  const options = await call<{ projects: { commands: string[] }[] }>(
    await f.login('elena@north.test'),
    '/ai/options',
  )
  assert.deepEqual(options.projects[0]?.commands, [])
})
