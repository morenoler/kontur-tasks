import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { initialCoverage, loadSpec, validateCoverage } from '../../scripts/spec-index.js'
import { declaredTests } from '../../scripts/spec-tests.js'
import { applyUpdates, selectEntries, summarize } from '../../scripts/spec-progress.js'

const source = readFileSync('docs/spec.md', 'utf8')
const spec = loadSpec(source)
const file = 'tests/unit/spec-coverage.test.ts'
const name = 'Q3-02 AC-Q3-01: every passed row needs its own linked test'
const report = {
  success: true,
  finished_at: '2026-12-27T16:30:00Z',
  tests: [{ file, name }],
}
const update = {
  ids: ['Q3-02', 'AC-Q3-01'],
  state: 'passed',
  revision: 'ab1cd23',
  command: 'node --import tsx --test tests/unit/spec-coverage.test.ts',
  report: '.local/test-run.json',
  implementation_files: ['scripts/coverage.ts'],
}
const readReport = () => report

test('A1-03 Q3-02 Q3-04: R2 indexes each milestone, package and check exactly once', () => {
  const coverage = initialCoverage(spec)
  const info = summarize(spec, coverage.entries)
  assert.equal(coverage.entries.length, 236)
  assert.equal(Object.keys(spec.packages).length, 23)
  assert.equal(info.requirements.total, 160)
  assert.equal(info.checks.total, 76)
  assert.equal(info.requirements.passed, 0)
  assert.equal(info.requirements.percent, 0)
  assert.deepEqual(info.next, ['T00'])
  assert.deepEqual(selectEntries(spec, coverage.entries, { through: 'M1' }).length, 74)
  assert.equal(selectEntries(spec, coverage.entries, { package: 'T01' }).length, 22)
  assert.equal(selectEntries(spec, coverage.entries, { package: 'T00' }).length, 19)
  assert.throws(() => selectEntries(spec, coverage.entries, { through: 'M7' }), /M7/)
  assert.throws(() => selectEntries(spec, coverage.entries, { package: 'T25' }), /T25/)
  validateCoverage(spec, coverage)
})

test('Q3-02: divergence of Markdown, package graph and R2 fails the integrity gate', () => {
  assert.throws(() => loadSpec(source.replace('**W1-02** [M1]', '**W1-02** [M2]')), /W1-02/)
  assert.throws(() => loadSpec(source.replace('| AC-Q2-08 · M6 |', '| AC-Q2-88 · M6 |')), /Q2-/)
  assert.throws(() => loadSpec(source.replace('"needs": ["T00"]', '"needs": ["T01"]')), /T01/)
  assert.throws(() => loadSpec(source.replace('"A1-01", "A1-02"', '"A1-02", "A1-02"')), /A1-/)
  const coverage = initialCoverage(spec)
  coverage.entries[0]!.package = 'T88'
  assert.throws(() => validateCoverage(spec, coverage), /A1-01/)
  const incomplete = initialCoverage(spec)
  incomplete.entries.pop()
  assert.throws(() => validateCoverage(spec, incomplete), /Q3-02|236/)
})

test(name, () => {
  const original = initialCoverage(spec)
  const marked = applyUpdates(spec, original, [update], readReport)
  validateCoverage(spec, marked)
  const info = summarize(spec, marked.entries)
  assert.equal(info.checks.passed, 1)
  assert.equal(info.requirements.passed, 1)
  assert.equal(info.requirements.percent, 0.63)
  assert.equal(summarize(spec, original.entries).requirements.passed, 0)
  const row = marked.entries.find((r) => r.requirement === 'Q3-02')!
  assert.ok(row.acceptance.includes('AC-Q3-01'))
  row.tests = []
  assert.throws(() => validateCoverage(spec, marked), /Q3-02/)
})

test('Q3-03 Q3-05: failed, skipped and unrelated tests cannot close a requirement', () => {
  const original = initialCoverage(spec)
  for (const invalid of [
    { ...report, success: false },
    { ...report, tests: [] },
    { ...report, tests: [{ file, name: 'AC-Q3-02' }] },
    { ...report, tests: [{ file, name: 'Q3-020 AC-Q3-01' }] },
    { ...report, tests: [{ file, name: 'Q3-02 AC-Q3-01 Q3-99' }] },
  ]) {
    assert.throws(() => applyUpdates(spec, original, [update], () => invalid))
  }
  assert.throws(() => applyUpdates(spec, original, [{ ...update, ids: ['Q3-98'] }], readReport), /Q3-98/)
  assert.throws(() => applyUpdates(spec, original, [{ ...update, revision: '' }], readReport))
  assert.throws(() =>
    applyUpdates(spec, original, [{ ...update, implementation_files: ['../other.txt'] }], readReport),
  )
  assert.throws(() =>
    applyUpdates(spec, original, [{ ...update, implementation_files: ['C:/other.txt'] }], readReport),
  )
  assert.throws(() =>
    applyUpdates(spec, original, [{ ...update, implementation_files: ['.env'] }], readReport),
  )
})

test('Q3-03: a bulk edit is atomic, blocked needs context and re-opening changes progress', () => {
  const original = initialCoverage(spec)
  const draft = { ids: ['Q3-03'], state: 'in_progress' }
  const block = { ...draft, state: 'blocked' }
  assert.throws(() => applyUpdates(spec, original, [draft, { ids: ['T00'], state: 'todo' }], readReport))
  assert.ok(original.entries.every((entry) => entry.state === 'todo'))
  assert.throws(() => applyUpdates(spec, original, [draft, draft], readReport))
  assert.throws(() => applyUpdates(spec, original, [block], readReport))
  const blocked = applyUpdates(
    spec,
    original,
    [{ ...block, open_questions: ['Нет подключения', 'Получить тестовую конфигурацию'] }],
    readReport,
  )
  assert.equal(blocked.entries.find((e) => e.requirement === 'Q3-03')!.state, 'blocked')
  const complete = applyUpdates(spec, original, [update], readReport)
  const reopened = applyUpdates(spec, complete, [{ ids: ['Q3-02'], state: 'review' }], readReport)
  assert.equal(summarize(spec, reopened.entries).requirements.passed, 0)
})

test('Q3-02 AC-Q3-01: a stale name in an existing test file is rejected even with the correct ID', () => {
  const marked = applyUpdates(spec, initialCoverage(spec), [update], readReport)
  const row = marked.entries.find((r) => r.requirement === 'Q3-02')!
  row.tests[0]!.name = 'Q3-02 AC-Q3-01 old and removed'
  assert.throws(() => validateCoverage(spec, marked), /не найдено объявление теста/)
})

test('Q3-02: test declarations include constant and conditional titles, excluding comments, skips and placeholders', () => {
  const tests = declaredTests(
    'tests/unit/example.test.ts',
    [
      "const title = 'constant'",
      'test(title, () => {})',
      "test(flag ? 'left' : 'right', run)",
      "test('literal', { skip: false }, run)",
      "// test('removed', run)",
      'const description = "test(\'example\', run)"',
      "test.todo('later')",
      "test.skip('skipped', run)",
      "test('disabled', { skip: true }, run)",
      "test('placeholder', { todo: 'later' }, run)",
      "test('without a body')",
    ].join('\n'),
  )
  assert.deepEqual([...tests].sort(), ['constant', 'left', 'literal', 'right'])
})
