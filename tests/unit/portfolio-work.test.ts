import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeWork } from '../../packages/adapters/src/portfolio-work.js'
import { exampleId } from '../../packages/contracts/src/base.js'
import { workLimit, type WorkFile } from '../../packages/contracts/src/portfolio-work.js'
import { Problem } from '../../packages/domain/src/errors.js'

const opts = { project_id: exampleId, origin: 'jobs' }
const parse = (file: string, source: WorkFile['source'] = 'JIRA', fields: Partial<WorkFile> = {}) =>
  decodeWork({ ...opts, file, source, ...fields })
const sample = (name: string) => readFileSync('tests/fixtures/imports/portfolio-' + name + '.json', 'utf8')
test('S4-06: независимые адаптеры Jira и Azure DevOps, буквальные имена полей и даты календаря', () => {
  assert.deepEqual(parse('\uFEFF' + sample('jira'))[0], {
    external_id: 'DEL-31',
    native_id: '319',
    summary: 'Доставка ко времени',
    team: 'Delivery',
    status: 'Active',
    start_date: '2027-01-18',
    due_date: '2027-02-14',
    points: 5,
  })
  assert.deepEqual(parse(sample('azure'), 'AZURE_DEVOPS')[0], {
    external_id: '319',
    native_id: '319',
    summary: 'Отслеживание адреса',
    team: 'Shop\\Map',
    status: 'New',
    start_date: '2027-01-05',
    due_date: '2027-01-24',
    points: 8,
  })
  const rows = parse(
    JSON.stringify([
      {
        id: 42,
        summary: 'Уведомление',
        status: { displayName: 'New' },
        customfield_10: 'Time',
        'Team.value': { value: 'Разработка' },
        days: '2027-02-01T23:55:00-10:00',
        story: '1,5',
      },
    ]),
    'JIRA',
    { team_field: 'Team.value', start_field: 'days', points_field: 'story' },
  )
  assert.equal(rows[0]?.external_id, '42')
  assert.equal(rows[0]?.team, 'Разработка')
  assert.equal(rows[0]?.points, 1.5)
  assert.equal(rows[0]?.start_date, '2027-02-01')
  const azure = parse(
    '[{"System.Id":56,"System.TeamProject":"North","System.Title":"Индекс","System.State":"Open"}]',
    'AZURE_DEVOPS',
  )
  assert.equal(azure[0]?.team, 'North')
  assert.equal(azure[0]?.due_date, undefined)
})
test('S4-06 A3-03: повторяющиеся внешние идентификаторы, опасные имена и неполные строки отклоняются до сопоставления', () => {
  const valid = { key: 'UX-9', id: '11', summary: 'Проверка', team: 'Дизайн', status: 'Open' }
  for (const file of [
    '',
    '{}',
    '[]',
    '[null]',
    '[{"fields":1}]',
    JSON.stringify(Array(workLimit + 1).fill(valid)),
    JSON.stringify([valid, { ...valid, key: 'UX-10' }]),
    JSON.stringify([valid, { ...valid, id: '12' }]),
    ...[
      { summary: '\0' },
      { id: null, key: null },
      { summary: ' ' },
      { team: [] },
      { status: {} },
      { points: -1 },
      { points: '1e3' },
      { duedate: {} },
      { startdate: '2027-01-01', duedate: '2026-11-30' },
      { duedate: '2027-02-29' },
    ].map((item) => JSON.stringify([{ ...valid, ...item }])),
  ]) {
    assert.throws(
      () => parse(file),
      (e) => e instanceof Problem && e.code === 'VALIDATION_ERROR',
    )
  }
  assert.throws(() => parse(JSON.stringify([valid]), 'JIRA', { team_field: '__proto__' }), Problem)
})
