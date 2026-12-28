import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  commandKey,
  commandMatch,
  commandTarget,
  projectTerm,
  sectionAllowed,
} from '../../apps/web/src/command-model.js'

test('B2-04 shortcuts preserve composition and alternative modifier combinations', () => {
  const key = {
    code: 'KeyK',
    key: 'л',
    altKey: false,
    ctrlKey: true,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
  }
  assert.equal(commandKey(key), 'palette')
  assert.equal(commandKey({ ...key, ctrlKey: false, metaKey: true }), 'palette')
  for (const extra of [
    { isComposing: true },
    { shiftKey: true },
    { altKey: true },
    { code: 'Slash', key: '/' },
  ]) {
    assert.equal(commandKey({ ...key, ...extra }), undefined)
  }
  assert.equal(commandKey({ ...key, ctrlKey: false, key: '?', shiftKey: true }), 'help')
  assert.equal(commandKey({ ...key, ctrlKey: false, key: '/' }), 'search')
})

test('B2-04 command visibility follows project actions, archival state and tenant role', () => {
  const task = { key: 'APP', archived_at: null, permissions: ['issue.create'] }
  const other = { ...task, key: 'SHOP' }
  assert.equal(commandTarget([task, other], 'shop'), other)
  assert.equal(commandTarget([task, { ...other, archived_at: '2026-12-08' }], 'shop'), task)
  assert.equal(commandTarget([{ ...task, permissions: ['project.view'] }]), undefined)
  assert.equal(sectionAllowed('groups', 'member'), false)
  assert.equal(sectionAllowed('members', 'member'), true)
  assert.equal(sectionAllowed('audit', 'admin'), true)
  assert.equal(sectionAllowed('members', 'guest'), false)
  assert.ok(commandMatch('Настройки проекта · SHOP · Интернет-магазин', 'shop  НАСТРОЙ'))
  assert.ok(!commandMatch('Проект', 'Проект SHOP'))
})

test('B2-04: search the catalog by key with the view before or after the project name', () => {
  const labels = ['Доска', 'Шкала времени', 'Board']
  assert.equal(projectTerm('  ДоСкА   SHOP ', labels), 'shop')
  assert.equal(projectTerm('Витрина  заказов ШКАЛА  ВРЕМЕНИ', labels), 'витрина заказов')
  assert.equal(projectTerm('SHOP  BOARD ', labels), 'shop')
  assert.equal(projectTerm('Канбан-доска', labels), 'канбан-доска')
  assert.equal(projectTerm('Доска', labels), '')
  assert.equal(projectTerm('QA 50%_1', labels), 'qa 50%_1')
})
