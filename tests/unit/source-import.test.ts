import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sources } from '../../packages/contracts/src/source-import.js'
import { decodeSource } from '../../packages/domain/src/source-import.js'

test('W5-04 AC-W5-04: six portable samples use one intermediate schema with unknown-field reporting', () => {
  for (const source of sources) {
    const sample = readFileSync('tests/fixtures/imports/' + source.toLowerCase() + '.json', 'utf8')
    const { items, unmapped_fields } = decodeSource(source, sample)
    assert.equal(items.length, 2, source)
    assert.equal(items[0]!.parent_external_id, items[1]!.external_id, source)
    assert.deepEqual(
      items[1],
      {
        source,
        external_id: items[1]!.external_id,
        title: 'Публикация каталога',
        body: 'Задача июля',
        due_date: '2027-07-14',
        labels: ['market'],
        type: '',
        status: '',
        assignee: '',
        parent_external_id: '',
      },
      source,
    )
    assert.ok(unmapped_fields.includes('importance'), source)
  }
})
test('W5-04: legacy CSV, embedded labels and date handling, invalid documents fail closed', () => {
  const text =
    'Issue key,Summary,Issue Type,Status,Assignee,Due date,Labels,External Ref\r\nTZ-8,"Договор, июль",Task,In progress,User,2027-07-14,A|B,51'
  const { items, unmapped_fields } = decodeSource('JIRA', text)
  assert.deepEqual(items[0], {
    source: 'JIRA',
    external_id: 'TZ-8',
    title: 'Договор, июль',
    body: '',
    due_date: '2027-07-14',
    labels: ['A', 'B'],
    type: 'Task',
    status: 'In progress',
    assignee: 'User',
    parent_external_id: '',
  })
  assert.deepEqual(unmapped_fields, ['External Ref'])
  for (const raw of [
    '{',
    '[3]',
    '{}',
    '[]',
    '[{"fields":{"summary":"Missing key"}}]',
    'X',
    'null',
    '[{"key":"A","fields":{}}]',
  ])
    assert.throws(() => decodeSource('JIRA', raw))
})
