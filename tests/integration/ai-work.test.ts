import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { IssueDetail, ProjectDetail } from '../../packages/contracts/src/types.js'
import type { AiRequest } from '../../packages/contracts/src/ai-model.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { aiDesk, agent, byId, approve, edits, notes, sampleTasks, sessions } from '../fixtures/ai-session.js'
import { call, post, patch } from '../fixtures/service-wire.js'

test('X4-02 X4-03: notes preserve parent references and field values, missing selection rolls back the entire batch', async (t) => {
  const f = await aiDesk(t)
  const project = await call<ProjectDetail>(f.anna, '/projects/' + p.north)
  const child = project.types.find((type) => type.level === -1)!
  const tasks = sampleTasks(3)
  f.reply((packet) => {
    const input = JSON.parse(packet.messages[1].content)
    const type = (level: number) => input.types.find((t: { level: number }) => t.level === level).ref
    const actions = tasks.actions.map((a, i) => ({
      ...a,
      type_ref: type(i === 2 ? -1 : 0),
      parent_ref: i === 2 ? 'N2' : null,
      fields: { ...a.fields, description: 'Проверить договор', due_date: '2027-04-23' },
    }))
    return {
      done: true,
      message: { role: 'assistant', content: JSON.stringify({ actions }) },
      prompt_eval_count: 12,
      eval_count: 5,
    }
  })
  const session = await f.generate({
    ...notes,
    targets: { project_id: p.north, type_ids: [p.bug, child.id] },
  })
  assert.ok(session.review, session.failure ?? 'missing')
  const path = byId(session.id) + '/apply'
  await call(f.anna, path, approve(session, [0, 2]), 422)
  const found = await call<{ data: unknown[] }>(
    f.anna,
    '/search',
    post({ jql: 'project = SHOP', fields: ['key'] }),
  )
  assert.equal(found.data.length, 0)
  await call(f.anna, path, approve(session, [2, 1]))
  const committed = await f.read(session.id)
  const read = async (index: number) =>
    f.issue(committed.results.find((r) => r.action_id === session.review!.diff[index]!.id)!.issue_id!)
  const sub = await read(2),
    parent = await read(1)
  assert.equal(sub.parent_id, parent.id)
  assert.equal(sub.description, 'Проверить договор')
  assert.equal(parent.due_date, '2027-04-23')
  assert.equal(parent.points, 2)
  assert.equal(sub.type_id, child.id)
})

test('X4-02 X4-03 X4-04: a reviewed group uses normal edit, comment and link commands, leaving unselected changes alone', async (t) => {
  const f = await aiDesk(t)
  const a = await f.add('Первый заказ', { points: 2 }),
    b = await f.add('Второй заказ')
  const request: AiRequest = {
    ...agent(a.id, b.id),
    mode: 'AGENT',
    targets: { project_id: p.north, issue_ids: [a.id, b.id] },
    budget: 4,
    commands: ['UPDATE', 'LINK', 'COMMENT'],
  }
  const proposals = [
    { kind: 'LINK', issue: 'I1', target: 'I2', relation: 'RELATES' },
    {
      kind: 'UPDATE',
      issue: 'I1',
      fields: {
        summary: 'Уточнение заказа',
        description: 'Проверяемые условия',
        due_date: '2027-05-01',
        points: 3,
      },
    },
    { kind: 'COMMENT', issue: 'I2', body: 'Связали оба заказа' },
    { kind: 'UPDATE', issue: 'I2', fields: { description: 'Не подтверждено' } },
  ]
  f.answer({ actions: proposals })
  const session = await f.generate(request)
  assert.ok(session.review, session.failure ?? 'missing')
  assert.deepEqual(
    session.review.diff.map((d) => d.kind),
    ['LINK', 'UPDATE', 'COMMENT', 'UPDATE'],
  )
  const update = session.review.diff[1]!
  assert.ok(update.kind === 'UPDATE')
  assert.deepEqual(update.before, {
    summary: a.summary,
    description: a.description,
    due_date: a.due_date,
    points: a.points,
  })
  assert.equal((await f.issue(a.id)).summary, a.summary)
  await call(f.anna, byId(session.id) + '/apply', approve(session, [0, 1, 2]))
  const first = await f.issue(a.id),
    second = await f.issue(b.id)
  assert.equal(first.summary, 'Уточнение заказа')
  assert.equal(first.points, 3)
  assert.equal(first.links[0]?.issue.id, b.id)
  assert.equal(second.description, b.description)
  const comments = await call<{ data: { body: string; visibility: string }[] }>(
    f.anna,
    '/issues/' + b.id + '/comments',
  )
  assert.equal(comments.data.length, 1)
  assert.equal(comments.data[0]?.body, 'Связали оба заказа')
  assert.equal(comments.data[0]?.visibility, 'SHARED')
  // First edit is rolled back if a subsequent command hits an existing link.
  f.answer({ actions: [{ kind: 'UPDATE', issue: 'I1', fields: { points: 9 } }, proposals[0]] })
  const duplicate = await f.generate(request)
  await call(f.anna, byId(duplicate.id) + '/apply', approve(duplicate), 409)
  assert.equal((await f.issue(a.id)).points, 3)
  assert.equal((await f.read(duplicate.id)).state, 'AWAITING_REVIEW')
})

test('X4-03 X4-04 AC-Q2-08: changing an unselected source or a shared comment invalidates approval of all dependent actions', async (t) => {
  const f = await aiDesk(t)
  const a = await f.add('Первый'),
    b = await f.add('Второй')
  f.answer(edits)
  const session = await f.generate(agent(a.id, b.id))
  await call<IssueDetail>(f.anna, '/issues/' + b.id, patch({ points: 3 }))
  await call(f.anna, byId(session.id) + '/apply', approve(session, [0]), 412)
  const stale = await f.read(session.id)
  assert.equal(stale.failure, 'STALE_SOURCE')
  assert.equal(stale.review, null)
  assert.equal((await f.issue(a.id)).summary, a.summary)
  const again = await f.generate(agent(a.id, b.id))
  await call(
    f.anna,
    '/issues/' + b.id + '/comments',
    post({ visibility: 'SHARED', body: 'Условия изменились' }),
    201,
  )
  await call(f.anna, byId(again.id) + '/apply', approve(again, [0]), 412)
  assert.equal((await f.issue(a.id)).summary, a.summary)
})

test('X4-02 X4-04 AC-X4-01: natural search is parsed by W4, scoped and executed as the requesting user. Editor provides selectable text only', async (t) => {
  const f = await aiDesk(t)
  const a = await f.add('Согласовать запуск', { points: 5 })
  await f.add('Другая работа', { points: 1 })
  const question: AiRequest = {
    mode: 'SEARCH',
    targets: { project_id: p.north },
    instruction: 'Найти крупные задачи про запуск',
  }
  const conditions = [
    { field: 'summary', operator: '~', value: 'запуск' },
    { field: 'points', operator: '>=', value: '3' },
  ]
  f.answer({ conditions, join: 'AND', ambiguities: ['Три балла и выше'] })
  const search = await f.generate(question, f.ivan)
  assert.ok(search.review, search.failure ?? 'search')
  const action = search.review.diff[0]!
  assert.ok(action.kind === 'QUERY')
  assert.equal(action.jql, 'project = SHOP AND (summary ~ "запуск" AND points >= 3)')
  assert.deepEqual(action.ambiguities, ['Три балла и выше'])
  const result = await call<{ data: { id: string }[] }>(
    f.ivan,
    '/search',
    post({ jql: action.jql, fields: ['summary'] }),
  )
  assert.deepEqual(
    result.data.map((r) => r.id),
    [a.id],
  )
  await call(f.ivan, byId(search.id) + '/apply', approve(search))
  f.answer({
    join: 'OR',
    conditions: [
      { field: 'due', operator: 'IS EMPTY', value: '' },
      { field: 'statusCategory', operator: '=', value: 'TODO' },
    ],
    ambiguities: [],
  })
  assert.equal((await f.generate(question)).state, 'AWAITING_REVIEW')
  f.answer({
    join: 'AND',
    conditions: [{ field: 'points', operator: '>', value: '1 OR project = OTHER' }],
    ambiguities: [],
  })
  assert.equal((await f.generate(question)).failure, 'INVALID_RESPONSE')
  f.answer({
    join: 'AND',
    conditions: [{ field: 'due', operator: '>', value: '2027-02-30' }],
    ambiguities: [],
  })
  assert.equal((await f.generate(question)).failure, 'INVALID_RESPONSE')
  const editor: AiRequest = {
    mode: 'EDITOR',
    field: 'DESCRIPTION',
    operation: 'TESTS',
    targets: { project_id: p.north },
    instruction: 'Перечисли тесты',
    fragment: 'Проверить заказ',
  }
  f.answer({ variants: ['Отклонить пустой заказ', 'Проверить повторную отправку', 'Отклонить пустой заказ'] })
  const draft = await f.generate(editor)
  assert.equal(draft.review?.diff.length, 2)
  await call(f.anna, byId(draft.id) + '/apply', approve(draft, [1]))
  assert.equal((await f.issue(a.id)).version, a.version)
  assert.equal((await f.issue(a.id)).description, a.description)
  f.answer({ variants: ['a'.repeat(256)] })
  assert.equal((await f.generate({ ...editor, field: 'SUMMARY' })).failure, 'INVALID_RESPONSE')
  await call(f.anna, sessions, post({ ...editor, fragment: 'password=do-not-send' }), 422)
})
