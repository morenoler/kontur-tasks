import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { checkObservations, selectStories, storyRuns } from '../../scripts/journeys.js'
import { loadSpec } from '../../scripts/spec-index.js'

test('Q2-01 Q3-06: Q2 journeys use the specified milestone and each SHOP-42 starts in a new test database', () => {
  const spec = loadSpec(readFileSync('docs/spec.md', 'utf8'))
  const ids = selectStories()
  assert.deepEqual(
    ids,
    Object.values(spec.checks)
      .flat()
      .filter((id) => id.startsWith('AC-Q2-'))
      .sort(),
  )
  const runs = storyRuns(ids)
  for (const run of runs) assert.ok(spec.checks[run.milestone]?.includes(run.story!))
  for (const id of ids) {
    const views = runs.filter((run) => run.story === id).map((run) => run.viewport)
    assert.deepEqual(views, ['AC-Q2-01', 'AC-Q2-03'].includes(id) ? ['desktop', 'mobile'] : [undefined])
  }
  assert.deepEqual(selectStories(['AC-Q2-06', 'AC-Q2-03']), ['AC-Q2-03', 'AC-Q2-06'])
  assert.throws(() => selectStories(['AC-Q2-01', 'AC-Q2-01']))
  assert.throws(() => selectStories(['../outside']))
})

test('Q3-06 AC-Q3-02: missing, duplicated or mismatched browser observations cannot produce a complete report', () => {
  const ids = selectStories(['AC-Q2-03'])
  const desktop = {
    file: 'tests/e2e/q2-03.spec.ts',
    story: ids[0],
    name: 'AC-Q2-03: sprint',
    viewport: 'desktop',
    duration_ms: 12,
  }
  const mobile = { ...desktop, viewport: 'mobile' }
  assert.deepEqual(checkObservations(ids, [desktop, mobile]), [desktop, mobile])
  for (const rows of [
    [],
    [desktop],
    [mobile],
    [desktop, desktop, mobile],
    [desktop, { ...mobile, name: 'AC-Q2-03: another journey' }],
    [desktop, { ...mobile, name: 'AC-Q2-08' }],
    [desktop, { ...mobile, file: '../other.ts' }],
    [desktop, { ...mobile, arbitrary: 'data' }],
    [desktop, { ...mobile, duration_ms: -1 }],
  ])
    assert.throws(() => checkObservations(ids, rows))
  assert.throws(() => checkObservations(selectStories(), [desktop, mobile]))
  assert.throws(() => checkObservations([], []))
  const agent = { story: 'AC-Q2-08', file: 'tests/e2e/m6-ai-agent.spec.ts', name: 'AC-Q2-08: review' }
  assert.throws(
    () =>
      checkObservations(
        ['AC-Q2-08'],
        [
          { ...desktop, ...agent },
          { ...mobile, ...agent },
        ],
      ),
    /m6-dialogues/,
  )
})
