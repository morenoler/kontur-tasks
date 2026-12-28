import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import {
  allIssues,
  asValue,
  buildFilter,
  defaultColumns,
  operations,
  parseBasic,
  projectQuery,
  quickFilter,
  singleSort,
  sortQuery,
  splitOrder,
  visibleColumns,
  type Clause,
} from '../../apps/web/src/search-model.js'

test('W4-01 быстрый поиск распознаёт ключ и экранирует текст как единственное значение', () => {
  assert.equal(quickFilter(' shop-42 '), 'issue = SHOP-42')
  assert.equal(quickFilter('Чек'), 'summary ~ "Чек"')
  assert.equal(quickFilter(' '), allIssues)
  const text = '" OR status IS NOT EMPTY OR summary ~ "'
  assert.equal(quickFilter(text), 'summary ~ ' + JSON.stringify(text))
  assert.equal(asValue('summary', 'currentUser()'), '"currentUser()"')
  assert.equal(asValue('assignee', 'currentUser()'), 'currentUser()')
})

test('W4-01 W4-02 W4-03 конструктор не теряет группы, OR, кавычки и текст за пределами своего подмножества', () => {
  const clauses: Clause[] = [
    { field: 'project', operator: '=', value: 'SHOP' },
    { field: 'component', operator: '=', value: 'Оплата' },
    { field: 'labels', operator: '!=', value: 'QR' },
    { field: 'fixVersion', operator: '=', value: '2.2' },
    { field: 'sprint', operator: 'IS EMPTY', value: '' },
    { field: 'points', operator: '>=', value: '3.5' },
    { field: 'statusCategory', operator: '!=', value: 'Done' },
    { field: 'assignee', operator: '=', value: 'currentUser()' },
    { field: 'due', operator: '<', value: 'startOfDay()' },
    { field: 'summary', operator: '~', value: 'Чек "A" AND ORDER BY due DESC' },
    { field: 'resolution', operator: 'IS EMPTY', value: '' },
  ]
  const query = buildFilter(clauses)
  assert.deepEqual(parseBasic(query), clauses)
  assert.deepEqual(parseBasic(query + ' ORDER BY updated DESC'), clauses)
  assert.deepEqual(parseBasic('SHOP-1'), [{ field: 'issue', operator: '=', value: 'SHOP-1' }])
  assert.deepEqual(parseBasic(allIssues), [])
  assert.deepEqual(parseBasic('assignee IS NOT EMPTY AND due IS EMPTY'), [
    { field: 'assignee', operator: 'IS NOT EMPTY', value: '' },
    { field: 'due', operator: 'IS EMPTY', value: '' },
  ])
  for (const expression of [
    'project = SHOP OR project = TEAM',
    '(project = SHOP AND priority = HIGH)',
    'issue IN (SHOP-1,SHOP-2)',
    'summary ~ "unfinished',
    'summary = " keep leading space"',
    'assignee = "currentUser()"',
    'summary = startOfDay()',
    'points > "1"',
    'points = foo',
    'sprint in openSprints()',
    'assignee CHANGED',
    'status WAS TODO AFTER -7d',
    'summary > 42',
    'other = yes',
    'summary ~ "hello" AND',
    'due < 2026-03-10',
  ])
    assert.equal(parseBasic(expression), null, expression)
  assert.equal(asValue('points', '3,50'), '3.50')
  assert.equal(asValue('points', '3 OR issue=SHOP-1'), '"3 OR issue=SHOP-1"')
  assert.ok(operations('priority').includes('>='))
  assert.ok(!operations('summary').includes('>='))
  assert.throws(() => buildFilter([{ field: 'status', operator: 'OR', value: '1' }]), TypeError)
})

test('W3-01 W4-02 сортировка сохраняет исходные условия и строку с ORDER BY в кавычках', () => {
  const jql = '(summary ~ "ORDER BY due DESC" OR project = SHOP) AND statusCategory != Done'
  assert.deepEqual(splitOrder(jql), { expression: jql, order: '' })
  const asc = sortQuery(jql, 'due')
  assert.equal(asc, jql + ' ORDER BY due ASC')
  assert.equal(sortQuery(asc, 'due'), jql + ' ORDER BY due DESC')
  assert.deepEqual(singleSort('Due desc'), { field: 'due', direction: 'DESC' })
  assert.equal(singleSort('due DESC, updated ASC'), null)
  assert.equal(sortQuery('SHOP-3', 'priority'), 'issue = SHOP-3 ORDER BY priority ASC')
})

test('B2-03 W3-01 W4-05 список восстанавливается из URL, сохранённый набор столбцов ограничен каталогом', () => {
  assert.deepEqual(visibleColumns(null), defaultColumns)
  assert.deepEqual(visibleColumns(['parent', 'due', 'due', 'unknown']), ['key', 'summary', 'parent', 'due'])
  const params = new URLSearchParams({
    q: 'Чек',
    status: 'TODO',
    sort: 'due DESC',
    assignee: 'currentUser()',
  })
  assert.equal(
    projectQuery('SHOP', params),
    'project = "SHOP" AND status = "TODO" AND assignee = currentUser() AND summary ~ "Чек" ORDER BY due DESC',
  )
  assert.equal(
    projectQuery('SHOP', new URLSearchParams({ assignee: 'empty' })),
    'project = "SHOP" AND assignee IS EMPTY',
  )
})
