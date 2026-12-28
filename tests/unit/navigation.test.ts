import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  safeOrder,
  sections,
  projectOrder,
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
  ])
  assert.deepEqual(projectOrder(['releases', 'board', 'summary', 'list']), [
    'releases',
    'board',
    'summary',
    'list',
    'calendar',
    'timeline',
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
