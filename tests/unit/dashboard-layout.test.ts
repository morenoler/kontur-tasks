import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Dashboard } from '../../packages/contracts/src/dashboards.js'
import { widgetDraft } from '../../apps/web/src/analytics-model.js'
import {
  layoutDraft,
  layoutChanged,
  widgetsToSave,
  draftSources,
  compareLayout,
  revisedLayout,
} from '../../apps/web/src/dashboard-layout.js'

const source = randomUUID()
const ids = new Map(['A', 'B', 'C', 'D', 'E'].map((k) => [k, randomUUID()]))
function open(key: string, title = key) {
  return { ...widgetDraft(source), title, id: ids.get(key)! }
}
const panel: Dashboard = {
  id: randomUUID(),
  owner_id: randomUUID(),
  name: 'Project',
  version: 1,
  visibility: 'PRIVATE',
  project_id: null,
  role: 'OWNER',
  is_default: false,
  widgets: [open('A'), open('B'), open('C')],
}
function draft(...widgets: Dashboard['widgets']) {
  return { ...layoutDraft(panel), rows: layoutDraft({ ...panel, widgets }).rows }
}
function fresh(widgets: Dashboard['widgets'], allowed = [true, true, true, true]) {
  return { current: { ...panel, version: 2, widgets }, allowed }
}
const names = (input: ReturnType<typeof revisedLayout>) =>
  input.rows.map((r) => ('title' in r.slot ? r.slot.title : 'private'))
const a = ids.get('A')!

test('P5-07 B2-05: a three-way dashboard review keeps the remote layout, local edits and stable IDs', () => {
  const input = draft(open('A', 'mine'), open('B', 'edited'), open('C'))
  const review = fresh([open('A', 'theirs'), open('B'), open('C', 'latest'), open('D')])
  const result = compareLayout(input, review)
  assert.deepEqual(
    result.rows.map((r) => r.kind),
    ['conflict', 'mine', 'current', 'current'],
  )
  assert.deepEqual(names(revisedLayout(result)), ['theirs', 'edited', 'latest', 'D'])
  const merged = revisedLayout(result, { [a]: 'mine' })
  assert.equal(merged.version, 2)
  assert.ok(layoutChanged(merged))
  assert.deepEqual(names(merged), ['mine', 'edited', 'latest', 'D'])
  assert.deepEqual(
    widgetsToSave(merged).map((w) => 'existing_id' in w && w.existing_id),
    review.current.widgets.map((w) => w.id),
  )
  assert.ok(!layoutChanged(layoutDraft(panel)))
  assert.ok(!layoutChanged(draft({ ...open('A'), overdue: false }, open('B'), open('C'))))
  assert.deepEqual(names(input), ['mine', 'edited', 'C'])
})

test('P5-07: remove or restore an edited widget only by explicit choice, never reuse a deleted ID', () => {
  const removed = compareLayout(draft(open('B'), open('C')), fresh([open('A', 'new'), open('B'), open('C')]))
  assert.deepEqual(names(revisedLayout(removed)), ['new', 'B', 'C'])
  assert.deepEqual(names(revisedLayout(removed, { [a]: 'mine' })), ['B', 'C'])
  const restored = compareLayout(
    draft(open('A', 'edit'), open('B'), open('C')),
    fresh([open('B'), open('C')]),
  )
  assert.equal(layoutChanged(revisedLayout(restored)), false)
  const save = widgetsToSave(revisedLayout(restored, { [a]: 'mine' }))
  assert.ok(!('existing_id' in save[0]!))
  const both = compareLayout(draft(open('B')), fresh([open('A'), open('B')]))
  assert.deepEqual(names(revisedLayout(both)), ['B'])
})

test('P5-07 AC-P5-04: redacted or denied slots cannot reveal the previous draft or override a server mask', () => {
  const input = draft(
    { ...open('A', 'secret'), filter_jql: 'project=SECRET' },
    open('B', 'hidden metric'),
    open('C'),
    open('D', 'removed'),
  )
  const current = [
    open('A', 'new'),
    { id: ids.get('B')!, width: 4, height: 1, restricted: true as const },
    open('C'),
  ]
  const sources = draftSources(input)
  assert.deepEqual(sources.sources[0], {
    source_id: source,
    source_type: 'PROJECT',
    filter_jql: 'project=SECRET',
  })
  const result = compareLayout(input, fresh(current, [false, true, true, false]))
  for (const secret of ['secret', 'SECRET', 'removed', 'hidden metric'])
    assert.ok(!JSON.stringify(result).includes(secret))
  assert.deepEqual(
    result.rows.map((r) => r.kind),
    ['hidden', 'hidden', 'same', 'hidden'],
  )
  const resolution = revisedLayout(result, Object.fromEntries([...ids.values()].map((k) => [k, 'mine'])))
  assert.deepEqual(names(resolution), ['new', 'private', 'C'])
  assert.deepEqual(widgetsToSave(resolution)[1], current[1])
  assert.equal(draftSources(resolution).sources.length, 2)
})

test('P5-07: preserve independent insertions, choose between conflicting moves and make room before saving', () => {
  const input = draft(open('C'), open('A'), open('D'), open('B'))
  const side = compareLayout(input, fresh([open('A'), open('E'), open('B'), open('C')]))
  assert.equal(side.orderConflict, false)
  assert.deepEqual(names(revisedLayout(side)), ['C', 'A', 'D', 'E', 'B'])
  const conflict = compareLayout(input, fresh([open('A'), open('C'), open('B')]))
  assert.equal(conflict.orderConflict, true)
  assert.deepEqual(names(revisedLayout(conflict)), ['A', 'C', 'D', 'B'])
  assert.deepEqual(names(revisedLayout(conflict, {}, 'mine')), ['C', 'A', 'D', 'B'])
  const many = fresh([
    ...panel.widgets,
    ...Array.from({ length: 21 }, (_, i) => ({ ...open('E', String(i)), id: randomUUID() })),
  ])
  const full = compareLayout(input, many)
  assert.equal(revisedLayout(full).rows.length, 25)
  assert.equal(revisedLayout(full, { [ids.get('D')!]: 'current' }).rows.length, 24)
})
