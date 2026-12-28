import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  goalSubmission,
  goalInitial,
  numberInput,
  setPrimary,
  linkBody,
  moveOwner,
  rawPercent,
} from '../../apps/web/src/goal-model.js'
import type { Goal, GoalLink } from '../../packages/contracts/src/goals.js'

const epic: GoalLink = {
  id: 'epic',
  target_id: 'target',
  key: 'EP-2',
  name: 'Открыть доступ',
  kind: 'EPIC',
  primary: true,
  sync_name: true,
  sync_dates: true,
  sync_labels: true,
}
const goal: Goal = {
  id: 'goal',
  version: 1,
  name: epic.name,
  description: '',
  owner_id: 'owner',
  team_id: null,
  start_date: '2027-01-01',
  end_date: '2027-02-01',
  labels: ['a', 'b'],
  state: 'ON_TRACK',
  unit: 'дн.',
  baseline: 20,
  target: 10,
  current: 5,
  progress: 1.5,
  display_percent: 100,
  links: [epic],
  subscribed: false,
  can_edit: true,
}

test('X3-03 синхронизированные поля эпика исключены из PATCH, отвязка снова разрешает редактирование', () => {
  const draft = goalInitial('owner', '2027-01-01', '2027-02-01', goal)
  assert.deepEqual(goalSubmission(draft, goal), {})
  assert.deepEqual(
    goalSubmission(
      { ...draft, name: 'B', labels: ['B'], start_date: '2027-02-02', description: 'Цель' },
      goal,
    ),
    { description: 'Цель' },
  )
  assert.deepEqual(goalSubmission({ ...draft, name: 'B', labels: ['B'] }, { ...goal, links: [] }), {
    name: 'B',
    labels: ['B'],
  })
  assert.equal(goalSubmission({ ...draft, start_date: '2027-02-02' }, { ...goal, links: [] }), null)
  const create = goalInitial('me', '2027-01-01', '2027-02-01')
  assert.equal(goalSubmission(create), null)
  assert.equal(goalSubmission({ ...create, name: 'A', labels: ['План', 'план'] }), null)
  assert.equal(goalSubmission({ ...create, name: 'A', labels: ['два слова'] })?.labels?.[0], 'два слова')
})

test('X3-03 нулевая, обратная и выходящая за диапазон шкалы, очистка и валидация полей', () => {
  const draft = goalInitial('owner', '', '', goal)
  for (const x of ['', ' ', 'NaN', 'Infinity', '1e99', '0x12', '0,0,1']) assert.equal(numberInput(x), null)
  assert.equal(numberInput(' -2,5 '), -2.5)
  assert.equal(numberInput('0'), 0)
  assert.equal(rawPercent(1.5, 'ru'), '150%')
  assert.equal(rawPercent(-0.15, 'en'), '-15%')
  assert.equal(rawPercent(null, 'ru'), '—')
  assert.equal(goalSubmission({ ...draft, current: '' }, goal), null)
  assert.equal(goalSubmission({ ...draft, unit: ' ' }, goal), null)
  assert.deepEqual(goalSubmission({ ...draft, target: '20' }, goal), { target: 20 })
  assert.deepEqual(goalSubmission({ ...draft, measured: false }, goal), {
    unit: null,
    baseline: null,
    current: null,
    target: null,
  })
})

test('X3-03 смена основного эпика удаляет прежние флажки, ссылки не передают заголовки задач', () => {
  const next = {
    ...epic,
    id: 'n',
    target_id: 't',
    primary: false,
    sync_name: false,
    sync_labels: false,
    sync_dates: false,
  }
  const other = { ...next, id: 'o', kind: 'ISSUE' as const, target_id: 'o' }
  const list = setPrimary([epic, next, other], 't')
  assert.deepEqual(
    list.map((l) => l.primary),
    [false, true, false],
  )
  assert.deepEqual(
    setPrimary(list, 'o').map((l) => l.primary),
    [false, false, false],
  )
  assert.deepEqual(linkBody(list)[0], {
    kind: 'EPIC',
    target_id: 'target',
    primary: false,
    sync_name: false,
    sync_dates: false,
    sync_labels: false,
  })
  assert.deepEqual(moveOwner(['alice', 'bob'], 'charles'), ['alice', 'bob', 'charles'])
  assert.deepEqual(moveOwner(['alice', 'bob'], 'alice'), ['alice', 'bob'])
})
