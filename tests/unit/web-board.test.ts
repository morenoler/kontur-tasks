import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Issue, Status } from '../../packages/contracts/src/types.js'
import {
  allowedTargets,
  matchesCard,
  uniqueCards,
  groupCards,
  mappedColumns,
  cardColor,
} from '../../apps/web/src/board-model.js'

const status = (code: string, category: Status['category']): Status => ({
  id: code,
  code,
  name: code,
  name_en: code,
  category,
})
const todo = status('TODO', 'TODO')
const doing = status('DOING', 'IN_PROGRESS')
const review = status('REVIEW', 'IN_PROGRESS')
const done = status('DONE', 'DONE')
const columns = [
  { id: 'todo', statuses: [todo] },
  { id: 'working', statuses: [doing, review] },
  { id: 'finished', statuses: [done] },
]
const issue: Issue = {
  id: 'first',
  project_id: 'p',
  key: 'SHOP-42',
  summary: 'Чек приходит дважды',
  assignee_id: 'ivan',
  assignee: { id: 'ivan', name: 'Иван' },
  status: review,
  status_id: review.id,
  version: 3,
  priority_id: 'HIGH',
  priority: { id: 'HIGH', name: 'Высокий', name_en: 'High', code: 'HIGH' },
  due_date: '2027-01-15',
  labels: [],
  type_id: 'BUG',
  type: { id: 'BUG', name: 'Ошибка', name_en: 'Bug', code: 'BUG', level: 0 },
  flagged: false,
  parent_id: null,
  points: null,
  updated_at: '2026-03-10T12:00:00.000Z',
}

test('P1-02 AC-P1-01 доска отключает недоступные цели и не запускает переход внутри колонки', () => {
  assert.deepEqual([...allowedTargets('todo', columns, [{ to_status: doing }])], ['working'])
  assert.deepEqual([...allowedTargets('working', columns, [{ to_status: review }])], [])
  assert.deepEqual(
    [...allowedTargets('working', columns, [{ to_status: doing }, { to_status: done }])],
    ['finished'],
  )
  assert.deepEqual(
    [...allowedTargets('working', columns, [{ to_status: done }, { to_status: done }])],
    ['finished'],
  )
  assert.equal(allowedTargets('todo', columns, []).size, 0)
})

test('P1-01 фильтры применяются одновременно по названию, ключу, исполнителю и приоритету', () => {
  const filter = { text: ' ЧЕК ', assignee: 'ivan', priority: 'HIGH' }
  assert.ok(matchesCard(issue, filter))
  assert.ok(matchesCard(issue, { ...filter, text: 'shop-42' }))
  assert.ok(!matchesCard(issue, { ...filter, text: 'магазин' }))
  assert.ok(!matchesCard(issue, { ...filter, priority: 'LOW' }))
  assert.ok(!matchesCard(issue, { ...filter, assignee: 'anna' }))
  assert.ok(!matchesCard(issue, { ...filter, assignee: 'empty' }))
  assert.ok(matchesCard({ ...issue, assignee_id: null }, { ...filter, assignee: 'empty' }))
})

test('P1-01 P1-06 страницы колонок не дублируют карточку и оставляют только свежую версию', () => {
  const next = { ...issue, version: 4, summary: 'Обновлённое название' }
  const other = { ...issue, id: 'second', key: 'SHOP-43' }
  assert.deepEqual(uniqueCards([{ data: [issue, other] }, { data: [next, issue] }]), [next, other])
})

test('P1-03: сохраняем порядок дорожек по правилам и ставим прочие карточки в конец', () => {
  const item = { ...issue, original_seconds: null, remaining_seconds: null }
  const cards = [null, '10', '3', '3', '1', null].map((id, i) => ({
    ...item,
    id: String(i),
    lane: id === null ? null : { id, name: 'Дорожка ' + id },
  }))
  const lanes = groupCards(cards, 'QUERY')
  assert.deepEqual(
    lanes.map((l) => l.id),
    ['1', '3', '10', ''],
  )
  assert.deepEqual(
    lanes[1]?.items.map((item) => item.id),
    ['2', '3'],
  )
  assert.deepEqual(
    lanes[3]?.items.map((item) => item.id),
    ['0', '5'],
  )
  assert.equal(cardColor(item, 'NONE'), undefined)
  assert.notEqual(
    cardColor(item, 'PRIORITY'),
    cardColor({ ...item, priority: { ...item.priority, code: 'CRITICAL' } }, 'PRIORITY'),
  )
  assert.equal(cardColor(item, 'TYPE'), cardColor({ ...item, id: 'another' }, 'TYPE'))
})

test('P1-03: замена источника оставляет только доступные статусы и автоматически размещает все завершения', () => {
  const wip = { wip_min: null, wip_max: 3, include_subtasks: false }
  const config = columns.map((c) => ({ ...wip, name: c.id, status_ids: c.statuses.map((s) => s.id) }))
  const mapped = mappedColumns(config, [todo, review, status('NEW_DONE', 'DONE')])
  assert.deepEqual(
    mapped.map((c) => c.status_ids),
    [['TODO'], ['REVIEW'], ['NEW_DONE']],
  )
  assert.equal(mapped[1]?.wip_max, 3)
  assert.deepEqual(config[1]?.status_ids, ['DOING', 'REVIEW'])
})
