import { test } from 'node:test'
import { decimalText } from '../../apps/web/src/display-format.js'
import assert from 'node:assert/strict'
import type { DiscoveryConfig, IdeaField } from '../../packages/contracts/src/discovery.js'
import type { Idea } from '../../packages/contracts/src/ideas.js'
import {
  blankIdea,
  customValues,
  discoveryLayout,
  discoveryPath,
  effortBand,
  ideaBody,
  ideaChanges,
  ideaPath,
  layoutFromUrl,
  levelName,
  matrixGroups,
  timelineExtent,
} from '../../apps/web/src/discovery-model.js'

const fields: IdeaField[] = (['NUMBER', 'BOOLEAN', 'TEXT', 'DATE'] as const).map((kind) => ({
  key: kind.toLowerCase(),
  name: kind,
  kind,
  required: false,
  options: [],
}))
const config: DiscoveryConfig = {
  project_id: 'one',
  version: 3,
  grants: [],
  fields,
  can_manage: true,
  can_create: true,
  can_edit: true,
  can_contribute: true,
  types: [
    { id: 'archived', name: 'Архив', active: false },
    { id: 'active', name: 'Проект', active: true },
  ],
}

test('S4-01 S4-02: повтор правки отправляет изменённые поля и явную очистку, сохраняя нули и false', () => {
  const draft = blankIdea(config, 'me')
  assert.equal(draft.type_id, 'active')
  assert.equal(draft.owner_id, 'me')
  const initial = ideaBody(
    {
      ...draft,
      title: '  План  ',
      target: '0',
      effort: '1.5',
      rank_value: '0',
      reach: '0',
      confidence_pct: '0',
      fields: { number: '0', boolean: 'false', text: ' Поиск ', date: '2028-02-29' },
    },
    fields,
  )
  assert.deepEqual(initial.fields, { number: 0, boolean: false, text: 'Поиск', date: '2028-02-29' })
  assert.deepEqual(
    [
      initial.title,
      initial.target,
      initial.rank_value,
      initial.reach,
      initial.impact,
      initial.confidence_pct,
    ],
    ['План', 0, 0, 0, null, 0],
  )
  const stored = { ...initial, id: 'item', version: 3, owner_id: 'me', type_id: 'archived' } as Idea
  const edit = blankIdea(config, 'other', stored)
  assert.equal(edit.type_id, 'archived')
  assert.deepEqual(ideaChanges(ideaBody(edit, fields, stored), stored), {})
  edit.effort = ''
  edit.fields.text = ' '
  edit.fields.date = '2028-03-01'
  edit.title = 'Другой заголовок'
  assert.deepEqual(ideaChanges(ideaBody(edit, fields, stored), stored), {
    title: edit.title,
    effort: null,
    fields: { text: null, date: '2028-03-01' },
  })
  assert.deepEqual(customValues(fields, { boolean: 'true', other: 'неизвестно' }), { boolean: true })
  assert.equal(blankIdea(config, 'other', { ...stored, owner_id: null }).owner_id, '')
})

test('S4-03: даты шкалы включают последний день и не смещаются в переходах суток и високосных годах', () => {
  const empty = { start_date: null, end_date: null }
  const first = { start_date: '2028-02-28', end_date: null }
  const last = { start_date: null, end_date: '2028-03-02' }
  assert.equal(timelineExtent([empty]), null)
  const extent = timelineExtent([last, empty, first])!
  assert.deepEqual([extent.start, extent.end], ['2028-02-28', '2028-03-02'])
  assert.equal(extent.position(empty), null)
  assert.deepEqual(extent.position(first), { left: '0%', width: '25%' })
  assert.deepEqual(extent.position(last), { left: '75%', width: '25%' })
  assert.deepEqual(extent.position({ start_date: '2028-02-29', end_date: '2028-03-01' }), {
    left: '25%',
    width: '50%',
  })
  assert.deepEqual(timelineExtent([last])!.position(last), { left: '0%', width: '100%' })
})

test('S4-03 S4-04: границы матрицы, локализация оценки и адреса общих видов', () => {
  assert.deepEqual([null, 0.1, 1, 1.01, 3, 3.1].map(effortBand), [
    null,
    'light',
    'light',
    'medium',
    'medium',
    'heavy',
  ])
  assert.deepEqual([-1, 0, 1].map(levelName), ['subtask', 'task', 'epic'])
  assert.equal(decimalText(null, 'ru'), '—')
  assert.equal(decimalText('0.00', 'ru'), '0,00')
  assert.equal(decimalText('200.00', 'en'), '200.00')
  assert.equal(ideaPath('a/b'), '/ideas/a%2Fb')
  assert.equal(discoveryPath('A/B'), '/discovery/A%2FB/list')
  for (const [key, path] of Object.entries(discoveryLayout)) assert.equal(layoutFromUrl(path), key)
  assert.equal(layoutFromUrl('invalid'), undefined)
})

test('S4-03: compact and wide matrices group the same ideas once and preserve their ordering', () => {
  const values = [
    { impact: 2, effort: 1 },
    { impact: 2, effort: 1.01 },
    { impact: 2, effort: 3 },
    { impact: 0.25, effort: 3.01 },
    { impact: 1, effort: null },
    { impact: null, effort: 2 },
    { impact: null, effort: null },
  ] as const
  const { placed, groups, missing } = matrixGroups([...values])
  assert.deepEqual(placed, values.slice(0, 4))
  assert.deepEqual(missing, values.slice(4))
  assert.equal(groups.size, 3)
  assert.deepEqual(groups.get('2/light'), [values[0]])
  assert.deepEqual(groups.get('2/medium'), [values[1], values[2]])
  assert.deepEqual(groups.get('0.25/heavy'), [values[3]])
})
