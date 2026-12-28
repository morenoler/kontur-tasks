import test from 'node:test'
import assert from 'node:assert/strict'
import { releaseLocation, releaseParams, snapshotTotals } from '../../apps/web/src/release-route.js'
import type { ReleaseIssue, ReleaseWarning } from '../../packages/contracts/src/releases.js'

const id = '00000000-0000-4000-8000-000000000001'
test('P4-01 B2-03: ссылки на роль и снимок обратимы, повторные и противоречивые параметры отклоняются', () => {
  for (const tab of ['FIX', 'AFFECTS', 'snapshot'] as const)
    for (const archived of [false, true])
      assert.deepEqual(releaseLocation(releaseParams(id, archived, tab)), {
        archived,
        id,
        tab,
        invalid: false,
      })
  for (const input of [
    'release_id=',
    'release_id=bad',
    'tab=affects',
    'archived=1',
    'archived=true&archived=true',
    'release_id=' + id + '&release_id=' + id,
    'release_id=' + id + '&tab=fix&tab=affects',
    'release_id=' + id + '&tab=other',
  ]) {
    const route = releaseLocation(new URLSearchParams(input))
    assert.ok(route.invalid)
    assert.equal(route.id, undefined)
  }
})

test('P4-02 B1-05: сводка учитывает только переданные задачи и подтверждения, различает перенос и прочие предупреждения', () => {
  const item: ReleaseIssue = {
    id,
    key: 'FIX-1',
    summary: 'Выпуск',
    version: 2,
    status_id: id,
    category: 'DONE',
    resolution_id: null,
  }
  const warning = (kind: ReleaseWarning['kind']): ReleaseWarning => ({
    id: kind,
    kind,
    issue_id: id,
    parent_id: null,
  })
  const review = snapshotTotals({
    items: [item],
    warnings: [warning('OPEN'), warning('SUBTASK'), warning('FAILED_BUILD')],
  })
  assert.equal(review.visible, 1)
  assert.equal(review.open, 1)
  assert.equal(review.byType.size, 3)
  assert.deepEqual(snapshotTotals({ items: [], warnings: [] }), { visible: 0, open: 0, byType: new Map() })
})
