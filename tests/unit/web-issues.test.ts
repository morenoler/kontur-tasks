import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { IssueType, ProjectDetail, Status, Transition } from '../../packages/contracts/src/types.js'
import {
  acceptsParent, allowedParent, changedFields, createBody, defaultIssueType, durationValue, extractFields,
  issueResource, issueRoute, movesFor, needsResolution, prepareFields, secondsText, statusTone, todayAt,
  transitionBody, validKey, validPeriod, validSummary,
} from '../../apps/web/src/issue-model.js'
import { mentionText, safeMarkdownLink, surround } from '../../apps/web/src/markdown-tools.js'

const type = (code: string, level = 0): IssueType => ({ id: code, name: code, name_en: code, code, level })
const epic = type('EPIC', 1)
const story = type('STORY')
const task = type('TASK')
const bug = type('BUG')
const subtask = type('SUBTASK', -1)
const allTypes = [epic, story, task, bug, subtask]
const project: ProjectDetail = {
  template: 'STANDARD', template_revision: 1, scheme_id: 'own', scheme_revision: 1, board_kind: 'BASIC',
  id: 'one', key: 'SHOP', board_id: 'board', name: 'Магазин', favorite: false, permissions: [],
  kind: 'SOFTWARE', management_mode: 'TEAM', archived_at: null, version: 1, types: allTypes,
  statuses: [], resolutions: [], members: [], settings: {}, priorities: [type('HIGH'), type('NORMAL')],
}

test('W1-01 A3-01 Q2-02 форма готовит только разрешённую команду и сохраняет явную очистку полей', () => {
  const clean = prepareFields(project, 'anna')
  assert.equal(clean.priority_id, 'NORMAL')
  assert.equal(clean.reporter_id, 'anna')
  const draft = { ...clean, summary: ' Чек приходит дважды ', assignee_id: 'ivan', due_date: '2027-01-15' }
  assert.deepEqual(createBody(bug.id, clean, draft), {
    type_id: 'BUG', summary: 'Чек приходит дважды', assignee_id: 'ivan', due_date: '2027-01-15',
  })
  assert.deepEqual(changedFields(draft, { ...draft, assignee_id: null }), { assignee_id: null })
  assert.deepEqual(changedFields(draft, draft), {})
  const issue = { ...draft, id: 'one', status_id: 'DONE', resolution_id: 'FIXED', version: 10 }
  assert.deepEqual(extractFields(issue), draft)
})

test('W1-04 AC-W1-02 подзадача создаётся только у обычной задачи того же проекта', () => {
  for (const parent of [story, task, bug]) {
    assert.ok(acceptsParent(parent, epic))
    assert.ok(acceptsParent(subtask, parent))
    assert.ok(!acceptsParent(parent, task))
    assert.equal(defaultIssueType(allTypes, { parent: { id: 'a', key: 'SHOP-1', summary: '', type: parent } })?.id, subtask.id)
  }
  for (const candidate of allTypes) {
    assert.ok(!acceptsParent(candidate, subtask))
    assert.ok(!acceptsParent(epic, candidate))
  }
  assert.ok(!acceptsParent(subtask, epic))
  const child = { id: 'child', project_id: 'one', type: subtask }
  assert.ok(allowedParent(child, { ...child, id: 'parent', type: task }))
  assert.ok(!allowedParent(child, { ...child, type: task }))
  assert.ok(!allowedParent(child, { ...child, id: 'parent', type: task, project_id: 'two' }))
  assert.equal(defaultIssueType(allTypes), task)
  assert.equal(defaultIssueType([story]), story)
  assert.equal(defaultIssueType([subtask, story]), story)
  assert.equal(acceptsParent(type('FOLLOW_UP', -1), type('CANDIDATE')), true)
})

const status = (code: string, category: Status['category']): Status => ({ ...type(code), category })
const move = (code: string, target: Status): Transition => ({
  ...type(code), to_status: target, fields: {}, workflow_version_id: 'standard',
})

test('B3-01 B3-02 P1-02 AC-P1-01 один статус назначения допускает несколько разных переходов с резолюцией', () => {
  const done = status('DONE', 'DONE')
  const close = move('CLOSE', done)
  const reject = move('REJECT', done)
  const reopen = move('REOPEN', status('TODO', 'TODO'))
  const moves = [close, reject, reopen]
  assert.deepEqual(movesFor(moves, [done.id]), [close, reject])
  assert.deepEqual(movesFor(moves), moves)
  assert.deepEqual(movesFor(moves, ['REVIEW']), [])
  assert.ok(needsResolution(close))
  assert.ok(!needsResolution({ ...close, fields: { resolution_id: { required: false, options: [] } } }))
  assert.ok(needsResolution({ ...reopen, fields: { resolution_id: { required: true, options: [] } } }))
  assert.ok(!needsResolution(reopen))
  assert.deepEqual(transitionBody(close, 'FIXED', ' Проверено '), {
    transition_id: 'CLOSE', fields: { resolution_id: 'FIXED' }, comment: 'Проверено',
  })
  assert.deepEqual(transitionBody(reopen, 'FIXED'), { transition_id: 'REOPEN', fields: {} })
  assert.equal(statusTone(done), 'done')
  assert.equal(statusTone(reopen.to_status), 'todo')
  assert.equal(statusTone(status('REVIEW', 'IN_PROGRESS')), 'review')
  assert.equal(statusTone(status('DOING', 'IN_PROGRESS')), 'progress')
})

test('W1-01 W1-02 валидация полей и точных ссылок на задачу', () => {
  assert.ok(validSummary('Я'))
  assert.ok(validSummary('📦'.repeat(255)))
  assert.ok(!validSummary('я'.repeat(256)))
  assert.ok(!validSummary('    '))
  assert.ok(validPeriod(null, '2026-03-10'))
  assert.ok(validPeriod('2026-03-10', '2026-03-10'))
  assert.ok(!validPeriod('2026-03-11', '2026-03-10'))
  assert.equal(issueResource('shop-42'), '/issues/by-key/SHOP-42')
  assert.equal(issueRoute('SHOP-42'), '/i/SHOP-42')
  assert.ok(validKey('SHOP-1'))
  assert.ok(!validKey('SHOP-0'))
})

test('W1-03 B2-05 оценка времени не теряет секунды при смене локали, срок сравнивается по зоне', () => {
  for (const seconds of [0, 1, 60, 3600, 90933, null]) {
    for (const locale of ['ru', 'en'] as const) assert.equal(durationValue(secondsText(seconds, locale)), seconds)
  }
  assert.equal(durationValue('2ч 5м 1с'), 7501)
  assert.equal(durationValue('120'), 7200)
  assert.ok(Number.isNaN(durationValue('-10')))
  assert.ok(Number.isNaN(durationValue('1.5h')))
  const date = new Date('2026-03-10T01:00:00Z')
  assert.equal(todayAt('America/New_York', date), '2026-03-09')
  assert.equal(todayAt('UTC', date), '2026-03-10')
})

test('W2-01 Q1-02 адреса ссылок ограничены, упоминания хранят стабильный идентификатор', () => {
  for (const input of ['javascript:ignored', 'data:text/plain,x', '/local', 'file:///local', 'https://x y.com',
    'https://user:pass@example.com', 'https://', 'mailto:', 'user:invalid']) assert.equal(safeMarkdownLink(input), '')
  const id = '20000000-0000-4000-8000-000000000001'
  assert.equal(safeMarkdownLink('https://example.org/a'), 'https://example.org/a')
  assert.equal(safeMarkdownLink('mailto:p@example.org'), 'mailto:p@example.org')
  assert.equal(safeMarkdownLink('user:' + id), 'user:' + id)
  assert.equal(mentionText('Анна', id), '@[Анна](user:' + id + ') ')
  assert.deepEqual(surround('Важный текст', 0, 6, '**', '**'), { text: '**Важный** текст', start: 2, end: 8 })
})
