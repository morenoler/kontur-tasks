import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  safeOrder,
  sections,
  projectOrder,
  reorderVisible,
  viewEnabled,
  projectViews,
  safeView,
  validProjectOrder,
} from '../../packages/contracts/src/navigation.js'

test('B2-04: navigation permits only complete permutations and returns a defensive copy', () => {
  const saved = ['search', 'projects', 'favorites', 'home']
  const result = safeOrder(saved, sections)
  assert.deepEqual(result, saved)
  result.pop()
  assert.equal(saved.length, 4)
  for (const stale of [
    undefined,
    null,
    'home',
    ['home'],
    ['home', 'search', 'projects', 'home'],
    [...saved, 'unknown'],
  ]) {
    const fallback = safeOrder(stale, sections)
    assert.deepEqual(fallback, sections)
    assert.notEqual(fallback, sections)
  }
})

test('B2-04 P4-01: release tab completes legacy project preferences without losing their order', () => {
  assert.deepEqual(projectOrder(['board', 'list', 'summary']), [
    'board',
    'list',
    'summary',
    'releases',
    'calendar',
    'timeline',
    'backlog',
    'reports',
  ])
  assert.deepEqual(projectOrder(['releases', 'board', 'summary', 'list']), [
    'releases',
    'board',
    'summary',
    'list',
    'calendar',
    'timeline',
    'backlog',
    'reports',
  ])
  for (const stale of [
    ['list', 'board'],
    ['board', 'board', 'list'],
    ['list', 'summary', 'releases'],
    ['list', 'summary', 'board', 'other'],
    null,
  ]) {
    assert.equal(validProjectOrder(stale), false)
    assert.deepEqual(projectOrder(stale), projectViews)
  }
  assert.equal(safeView('releases'), 'releases')
  assert.equal(safeView('outside'), 'summary')
})

test('B2-03 B2-04: optional project tabs retain their slots while a board or a profile is disabled', () => {
  const older = ['timeline', 'list', 'board', 'calendar', 'summary', 'releases'] as const
  assert.deepEqual(projectOrder(older), [...older, 'backlog', 'reports'])
  assert.deepEqual(projectOrder([...older, 'reports']), [...older, 'reports', 'backlog'])
  assert.equal(validProjectOrder([...older, 'backlog', 'backlog']), false)
  assert.equal(validProjectOrder([...older, 'other']), false)
  const saved = projectOrder(['reports', ...older.slice(0, 2), 'backlog', ...older.slice(2)])
  const availability = { backlog: false, reports: false }
  const visible = saved.filter((v) => viewEnabled(v, availability))
  assert.deepEqual(visible, older)
  assert.deepEqual(reorderVisible(saved, visible.slice(1), availability), saved)
  assert.deepEqual(reorderVisible(saved, visible.toReversed(), availability), [
    'reports',
    'releases',
    'summary',
    'backlog',
    'calendar',
    'board',
    'list',
    'timeline',
  ])
  assert.deepEqual(
    saved.filter((v) => viewEnabled(v, { reports: true, backlog: false })),
    ['reports', ...older],
  )
  assert.equal(safeView('backlog'), 'backlog')
  assert.equal(safeView('reports'), 'reports')
})
