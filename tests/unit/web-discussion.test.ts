import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { IssueComment } from '../../packages/contracts/src/types.js'
import { affectedResources, readSignal } from '../../apps/web/src/change-signals.js'
import {
  clearDrafts, commentBody, discussionThreads, draftKey, loadDraft, mayEditComment, storeDraft, validComment,
} from '../../apps/web/src/discussion-model.js'

const root: IssueComment = {
  id: 'one', issue_id: 'issue-1', parent_id: null, version: 1, author: { id: 'writer', name: 'Author' },
  body: 'text', visibility: 'SHARED', created_at: '2026-03-10T01:00Z', updated_at: '2026-03-10T01:00Z', deleted_at: null,
}
const reply: IssueComment = { ...root, id: 'two', parent_id: root.id, visibility: 'INTERNAL' }

test('W2-01 Q1-02 ответы всегда указывают на корень и сохраняют ограничения родителя', () => {
  assert.deepEqual(commentBody('  текст  ', false), { body: 'текст', visibility: 'SHARED' })
  assert.deepEqual(commentBody('Ответ', true, root), { body: 'Ответ', visibility: 'INTERNAL', parent_id: root.id })
  assert.deepEqual(commentBody('Ещё', false, reply), { body: 'Ещё', visibility: 'INTERNAL', parent_id: root.id })
  assert.deepEqual(discussionThreads([reply, root]), [{ root, replies: [reply] }])
  assert.deepEqual(discussionThreads([reply]), [{ root: reply, replies: [] }])
  assert.ok(validComment('я'.repeat(30_000)))
  assert.ok(!validComment('я'.repeat(30_001)))
  assert.ok(!validComment('    '))
})

test('W2-01 B1-03 права на свою запись и на модерацию чужой записи разделены', () => {
  assert.ok(mayEditComment(root, 'writer', ['comment.shared']))
  assert.ok(!mayEditComment(root, 'other', ['comment.shared']))
  assert.ok(mayEditComment(root, 'other', ['comment.shared', 'comment.moderate']))
  assert.ok(!mayEditComment(reply, 'writer', ['comment.shared']))
  assert.ok(mayEditComment(reply, 'writer', ['comment.internal']))
  assert.ok(!mayEditComment({ ...root, deleted_at: '2026-03-11T00:00Z' }, 'writer', ['comment.shared']))
})

test('W2-01 AC-W2-01 черновики разделены по пользователю, организации, задаче и удаляются при выходе', () => {
  const values = new Map<string, string>()
  const existing = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  const storage = {
    key: (index: number) => Array.from(values.keys())[index],
    setItem: (key: string, value: string) => values.set(key, value),
    getItem: (key: string) => values.get(key),
    removeItem: (key: string) => values.delete(key),
    get length() { return values.size },
  }
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage })
  try {
    const scope = { tenant: 'north', user: 'one', issue: 'SHOP-1' }
    const key = draftKey(scope)
    const other = draftKey({ ...scope, tenant: 'south' })
    const payload = { internal: true, text: 'Personal note' }
    assert.ok(storeDraft(key, payload))
    assert.deepEqual(loadDraft(key), payload)
    for (const patch of [{ tenant: 'south' }, { user: 'two' }, { issue: 'SHOP-2' }, { reply: '2' }, { editing: '2' }]) {
      assert.equal(loadDraft(draftKey({ ...scope, ...patch })), undefined)
    }
    assert.ok(storeDraft(other, payload))
    values.set('other-page', 'keep')
    clearDrafts('north')
    assert.equal(loadDraft(key), undefined)
    assert.deepEqual(loadDraft(other), payload)
    clearDrafts()
    assert.equal(loadDraft(other), undefined)
    assert.equal(values.get('other-page'), 'keep')
  } finally {
    if (existing) Object.defineProperty(globalThis, 'sessionStorage', existing)
    else Reflect.deleteProperty(globalThis, 'sessionStorage')
  }
})

test('A3-06 X1-07 клиент перечитывает доступные ресурсы и игнорирует данные из SSE', () => {
  assert.deepEqual(readSignal('message', '{"type":"issue.updated","body":"hidden"}'), { type: 'issue.updated' })
  assert.deepEqual(readSignal('access_changed', ''), { type: 'access_changed' })
  assert.deepEqual(readSignal('message', '{"type":"access_changed","version":8}'), { type: 'access_changed', version: 8 })
  assert.deepEqual(readSignal('access_changed', '{"version":6}'), { type: 'access_changed', version: 6 })
  assert.deepEqual(readSignal('access_changed', '{"version":"6"}'), { type: 'access_changed' })
  assert.equal(readSignal('message', 'bad').type, 'resync_required')
  assert.deepEqual(affectedResources('notification.created'), ['/notifications'])
  assert.ok(affectedResources('comment.changed').includes('/issues/'))
  assert.ok(affectedResources('issue.created').includes('/boards/'))
  assert.ok(affectedResources('issue.updated').includes('/service/queues'))
  for (const path of ['/portfolio/', '/ideas/', '/scenarios/'])
    assert.ok(affectedResources('issue.updated').includes(path))
  assert.ok(affectedResources('comment.changed').includes('/service/requests'))
  assert.ok(affectedResources('project.updated').includes('/projects'))
  assert.deepEqual(affectedResources('resync_required'), [])
})
