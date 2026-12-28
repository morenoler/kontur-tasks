import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type {
  PlanCapacity,
  PlanOptions,
  PlanIssue,
  PlanValues,
} from '../../packages/contracts/src/plan-model.js'
import { allocationHeader } from '../../packages/contracts/src/plan-options.js'
import { schedulePlan } from '../../packages/domain/src/plan-schedule.js'
import {
  dependencyClosure,
  dependencyStatus,
  findCycle,
  type PlanningRow,
} from '../../packages/domain/src/plan-graph.js'
import { checkHorizon, checkPeriods, teamLoads } from '../../packages/domain/src/plan-capacity.js'
import {
  individualLoads,
  previewAllocations,
  importAllocations,
} from '../../packages/domain/src/plan-allocations.js'
import { comparePlans, difference } from '../../packages/domain/src/plan-differences.js'

const plan = { start_date: '2027-01-01', end_date: '2027-02-28', timezone: 'Europe/Moscow' }
const values: PlanValues = {
  included: true,
  start_date: null,
  due_date: null,
  team_id: 'T',
  initiative_id: null,
}
const make = (
  issue_id: string,
  points: number | null,
  priority_order: number,
  patch: Partial<PlanningRow> = {},
): PlanningRow => ({
  issue_id,
  points,
  priority_order,
  ...values,
  rank: null,
  team_ids: ['T'],
  level: 0,
  seconds: null,
  sprint_ids: [],
  done: false,
  missing_before: false,
  missing_after: false,
  ...patch,
})
const period = (start: number, capacity = 10): PlanCapacity => ({
  team_id: 'T',
  board_id: 'B',
  sprint_id: 's' + start,
  period_start: '2027-01-' + String(start).padStart(2, '0'),
  period_end: '2027-01-' + String(start + 6).padStart(2, '0'),
  unit: 'POINTS',
  capacity,
})
const slots = [period(4), period(11), period(18)]
const edge = (source_id: string, target_id: string) => ({ source_id, target_id })
const empty = { external: [], edges: [] }
const byDates = (issue_id: string, index: number) => ({
  issue_id,
  start_date: slots[index]!.period_start,
  due_date: slots[index]!.period_end,
})

test('P3-03 AC-P3-01: 6 + 4 fit the first sprint, 5 moves to the second, replay and input order are stable', () => {
  const rows = [make('B', 5, 2), make('C', 4, 1), make('A', 6, 3)]
  const output = schedulePlan({ rows, ...empty }, slots, [])
  assert.deepEqual(output, {
    cycle: [],
    skipped: [],
    changes: [byDates('A', 0), byDates('B', 1), byDates('C', 0)],
  })
  assert.deepEqual(schedulePlan({ rows: [...rows].reverse(), ...empty }, [...slots].reverse(), []), output)
  assert.ok(rows.every((row) => !row.start_date))
})
test('P3-03: ready queue orders by exact bigint board rank then id and reconsiders priorities after each assignment', () => {
  const ids = ['z', 'h', 'a', 'y', 'x', 'K', 'C', 'b', 'f', 'j', 'q']
  const rows = ids.map((id) => make(id, 1, 1))
  rows.push(
    make('R1', 1, 1, { rank: '9007199254740993' }),
    make('R2', 1, 1, { rank: '9007199254740992' }),
    make('Urgent', 5, 3),
  )
  const output = schedulePlan({ rows, external: [], edges: [edge('R2', 'Urgent')] }, slots, [])
  assert.deepEqual(
    output.changes.map((c) => c.issue_id),
    ['R2', 'Urgent', 'R1', ...ids.sort()],
  )
  assert.deepEqual(output.changes[1], byDates('Urgent', 1))
})
test('P3-03: reserve fixed work first, respect external bounds and reject missing dates or skipped dependencies', () => {
  const rows = [
    make('A', 6, 1, { ...byDates('A', 0) }),
    make('B', 6, 2),
    make('C', 4, 1),
    make('D', 5, 0),
    make('E', 1, 0),
    make('F', 1, 0),
    make('G', 1, 0),
    make('H', 2, 0),
    make('I', 1, 0, { missing_before: true }),
    make('J', 1, 0, { done: true }),
    make('K', 1, 0, { level: -1 }),
    make('L', 0, 0, { included: false }),
    make('M', 1, 0),
  ]
  const output = schedulePlan(
    {
      rows,
      external: [byDates('outside', 1), { issue_id: 'nodate', start_date: null, due_date: null }],
      edges: [
        edge('outside', 'C'),
        edge('D', 'outside'),
        edge('nodate', 'E'),
        edge('E', 'F'),
        edge('G', 'nodate'),
        edge('outside', 'H'),
      ],
    },
    slots,
    ['A', 'M'],
  )
  assert.deepEqual(output.changes, [byDates('B', 1), byDates('C', 2), byDates('H', 2)])
  assert.deepEqual(
    output.skipped.map((s) => s.code),
    [
      'LOCKED_OUTSIDE_PERIOD',
      'NO_CAPACITY',
      'NO_PREDECESSOR_DATE',
      'DEPENDENCY_SKIPPED',
      'NO_SUCCESSOR_DATE',
      'INCOMPLETE',
    ],
  )
})
test('P3-03: do not infer missing estimates, translate units or grant a schedule through a hidden team', () => {
  const rows = [
    make('A', null, 1, { seconds: 60 }),
    make('B', 0, 1, { team_id: null }),
    make('C', 2, 1, { team_ids: [] }),
    make('D', 0, 1),
  ]
  assert.deepEqual(
    schedulePlan({ rows, ...empty }, [period(4, 0)], []).skipped.map((v) => v.code),
    ['NO_ESTIMATE', 'NO_TEAM', 'NO_TEAM', 'NO_CAPACITY'],
  )
  assert.equal(schedulePlan({ rows: [make('X', null, 1)], ...empty }, [], []).skipped[0]!.code, 'NO_ESTIMATE')
  const work = [make('A', 0.1, 1), make('B', 0.2, 1)]
  assert.equal(schedulePlan({ rows: work, ...empty }, [period(4, 0.3)], []).changes.length, 2)
})
test('P3-02 AC-P3-03: inclusive bounds, incomplete dependency and cycle are reported without assigning any row', () => {
  const rows = [
    make('A', 2, 0, { ...byDates('A', 0) }),
    make('B', 2, 0, { start_date: '2027-01-10', missing_after: true }),
  ]
  const edges = [edge('A', 'B'), edge('B', 'A')]
  const graph = { rows, external: [], edges }
  assert.deepEqual(schedulePlan(graph, slots, []), { cycle: ['A', 'B', 'A'], changes: [], skipped: [] })
  const status = dependencyStatus(graph)
  assert.deepEqual(
    status.dependencies.map((v) => v.state),
    ['VIOLATION', 'INCOMPLETE'],
  )
  assert.deepEqual(
    status.warnings.map((v) => v.code),
    ['INCOMPLETE', 'DEPENDENCY_VIOLATION', 'INCOMPLETE', 'CYCLE', 'CYCLE'],
  )
  assert.deepEqual(
    dependencyClosure([...edges, edge('B', 'C'), edge('D', 'E')], ['C']),
    new Set(['A', 'B', 'C']),
  )
  assert.deepEqual(findCycle(Array.from({ length: 15000 }, (_, i) => edge(String(i), String(i + 1)))), [])
})
test('P3-04: Scrum measures sprint work and unestimated tasks without summing subtasks, zero returns no resource', () => {
  const rows = [
    make('A', 2, 0, { ...byDates('A', 0) }),
    make('B', null, 0, { sprint_ids: ['s4'] }),
    make('sub', 5, 0, { ...byDates('sub', 0), level: -1 }),
    make('X', 4, 0, { ...byDates('X', 1), seconds: 120 }),
    make('Y', 7, 0, { ...byDates('Y', 0), team_ids: [] }),
  ]
  const { loads, warnings } = teamLoads([period(4, 0), { ...period(11, 60), unit: 'SECONDS' }], rows)
  assert.deepEqual(loads[0], {
    ...period(4, 0),
    used: 2,
    unestimated: 1,
    issue_ids: ['A', 'B'],
    ratio: null,
    no_resource: true,
  })
  assert.equal(loads[1]!.ratio, 2)
  assert.deepEqual(
    warnings.map((w) => w.code),
    ['NO_CAPACITY', 'TEAM_OVERLOAD'],
  )
})
test('P3-04: validate board, local sprint dates, week, horizon, unit and overlapping periods', () => {
  const board = {
    id: 'B',
    name: 'B',
    project_id: 'P',
    home_project_id: 'P',
    filter_id: null,
    kind: 'SCRUM' as const,
  }
  const options: Pick<PlanOptions, 'teams' | 'boards' | 'sprints'> = {
    teams: [{ id: 'T', name: 'T', board_id: 'B' }],
    boards: [board],
    sprints: [
      {
        id: 's4',
        name: 'Sprint',
        board_id: 'B',
        starts_at: '2027-01-03T22:00:00Z',
        ends_at: '2027-01-10T18:00:00Z',
      },
    ],
  }
  checkHorizon(plan)
  assert.throws(() => checkHorizon({ ...plan, timezone: 'Missing/Rome' }))
  assert.throws(() => checkHorizon({ ...plan, end_date: '2026-01-01' }))
  checkPeriods(plan, [period(4)], options)
  for (const entry of [
    period(11),
    { ...period(4), board_id: 'Other' },
    { ...period(4), period_end: '2027-03-01' },
  ])
    assert.throws(() => checkPeriods(plan, [entry], options))
  assert.throws(() => checkPeriods(plan, [period(4), period(4)], options))
  const week = { ...period(4), sprint_id: null, unit: 'SECONDS' as const }
  options.boards = [{ ...board, kind: 'KANBAN' }]
  checkPeriods(plan, [week], options)
  for (const patch of [
    { unit: 'POINTS' as const },
    { capacity: 1.2 },
    { period_end: '2027-01-11' },
    { period_start: '2027-01-03' },
    { sprint_id: 's4' },
  ])
    assert.throws(() => checkPeriods(plan, [{ ...week, ...patch }], options))
  options.boards = [{ ...board, kind: 'BASIC' }]
  assert.throws(() => checkPeriods(plan, [week], options))
})
test('P3-05 AC-P3-02: 75% + two leave days = 46h and 115%, work and people totals agree', () => {
  const user_id = randomUUID(),
    other = randomUUID(),
    issue_id = randomUUID(),
    week_start = '2027-01-04'
  const scope = { plan, users: new Set([user_id, other]), issues: new Set([issue_id]) }
  const csv = [
    allocationHeader,
    [user_id, week_start, issue_id, 'WORK', '', '75', ''].join(','),
    [user_id, week_start, '', 'LEAVE', '', '', '2'].join(','),
  ].join('\r\n')
  const { allocations, errors } = importAllocations(csv, scope)
  assert.deepEqual(errors, [])
  allocations.push({ user_id: other, issue_id, week_start, kind: 'WORK', seconds: 3600 })
  const { people, work, warnings } = individualLoads(allocations)
  assert.deepEqual(people[0], { user_id, week_start, seconds: 46 * 3600, ratio: 1.15, overload: true })
  assert.equal(
    work.reduce((n, w) => n + w.seconds, 0),
    people.reduce((n, p) => n + p.seconds, 0),
  )
  assert.equal(work[0]!.seconds, 31 * 3600)
  assert.deepEqual(warnings, [{ code: 'PERSON_OVERLOAD', user_id, period_start: week_start }])
  for (const ending of [
    '\nmissing,data',
    '\n"unclosed',
    '\n' + [user_id, week_start, '', 'LEAVE', '-1', '', ''].join(','),
  ]) {
    assert.equal(importAllocations(csv + ending, scope).errors[0]!.row, 4)
  }
  assert.equal(importAllocations('bogus\nfoo', scope).errors[0]!.row, 1)
  const input = { user_id, week_start, issue_id, kind: 'WORK', percent: 75 }
  const bad = [
    { seconds: 5 },
    { user_id: randomUUID() },
    { kind: 'LEAVE' },
    { week_start: '2027-01-03' },
    { issue_id: randomUUID() },
    { percent: 0.01 },
    { percent: undefined },
  ]
  assert.deepEqual(
    previewAllocations(
      bad.map((entry) => ({ ...input, ...entry })),
      scope,
    ).errors.map((v) => v.row),
    [1, 2, 3, 4, 5, 6, 7],
  )
})
test('P3-01: compare dates, membership, previous load and risks, keep only deltas', () => {
  const row = (issue_id: string, patch: Partial<PlanValues> = {}): PlanIssue => ({
    ...values,
    ...patch,
    issue_id,
    project_id: 'p',
    key: issue_id,
    summary: issue_id,
    level: 0,
    parent_id: null,
    priority: 'NORMAL',
    done: false,
    points: null,
    seconds: 15,
    team_ids: ['T'],
    version: 1,
    base_version: 1,
    base_values: values,
    current_values: values,
    stale: false,
    can_edit: true,
    can_apply: false,
  })
  assert.deepEqual(difference(values, row('A', { team_id: null })), { team_id: null })
  const base = {
    id: 'S',
    issues: [row('A'), row('B'), row('C')],
    loads: [],
    people: [],
    warnings: [{ code: 'INCOMPLETE' as const }],
  }
  const result = comparePlans(base, {
    ...base,
    id: 'T',
    issues: [row('A', { due_date: '2027-01-05' }), row('C'), row('D')],
    warnings: [{ code: 'STALE' }],
  })
  assert.deepEqual(
    result.changes.map((c) => c.issue_id),
    ['A', 'B', 'D'],
  )
  assert.equal(result.changes[1]!.after, null)
  assert.equal(result.changes[2]!.before, null)
  assert.equal(result.risks_added[0]!.code, 'STALE')
  assert.deepEqual(result.risks_removed, base.warnings)
})
