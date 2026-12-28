import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { SlaInput, SlaPolicy } from '../../packages/contracts/src/service-queues.js'
import {
  acceptsEvent,
  selectPolicy,
  validateSla,
  type ServiceEvent,
} from '../../packages/domain/src/sla-policy.js'
import { Problem } from '../../packages/domain/src/errors.js'

const catalog = {
  statuses: new Set(['wait', 'done']),
  priorities: new Set(['high']),
  types: new Set(['login']),
}
const urgent: SlaPolicy = {
  metric: 'RESOLUTION',
  priority: 1,
  calendar: 'UTC',
  target_seconds: 300,
  when: { priority_id: 'high', request_type_id: 'login', channel: 'CHAT' },
  start: ['CREATED', 'REOPENED'],
  pause_status_ids: ['wait'],
  finish: [{ status_id: 'done' }],
}
const fallback: SlaPolicy = { ...urgent, priority: 2, when: {}, target_seconds: 7200, finish: ['DONE'] }
const first: SlaPolicy = {
  ...urgent,
  priority: 1,
  metric: 'FIRST_RESPONSE',
  when: {},
  finish: ['AGENT_REPLIED'],
  pause_status_ids: [],
}
const input: SlaInput = {
  project_id: 'service',
  calendars: [
    {
      code: 'UTC',
      name: 'Тест',
      time_zone: 'UTC',
      week: [{ weekday: 1, start: '09:00', end: '17:00' }],
      exceptions: [],
    },
  ],
  policies: [urgent, fallback, first],
}

test('S1-06: выбирается первое полное совпадение для каждой метрики независимо от другой', () => {
  validateSla(input, catalog)
  const rules = input.policies.map((definition) => ({ definition }))
  const facts = { priority_id: 'high', request_type_id: 'login', channel: 'CHAT' }
  assert.equal(selectPolicy(rules, 'RESOLUTION', facts).definition, urgent)
  assert.equal(selectPolicy(rules, 'FIRST_RESPONSE', facts).definition, first)
  for (const key of Object.keys(facts))
    assert.equal(selectPolicy(rules, 'RESOLUTION', { ...facts, [key]: 'other' }).definition, fallback)
  assert.throws(() => selectPolicy([], 'RESOLUTION', facts))
})

test('S1-06: однозначность приоритетов, обязательная последняя цель, границы проекта и календарей', () => {
  const invalid = (code: string, error: Partial<SlaInput>) =>
    assert.throws(
      () => validateSla({ ...input, ...error }, catalog),
      (e: unknown) => e instanceof Problem && e.errors?.[0]?.code === code,
    )
  invalid('FALLBACK_REQUIRED', { policies: [first] })
  invalid('FALLBACK_REQUIRED', { policies: [urgent, first] })
  invalid('FALLBACK_REQUIRED', { policies: [fallback, { ...urgent, priority: 3 }, first] })
  invalid('DUPLICATE_CALENDAR', { calendars: [...input.calendars, ...input.calendars] })
  const bad = (code: string, patch: Partial<SlaPolicy>) =>
    invalid(code, { policies: [{ ...urgent, ...patch }, fallback, first] })
  bad('DUPLICATE_PRIORITY', { priority: 2 })
  bad('UNKNOWN_CALENDAR', { calendar: 'HIDDEN' })
  bad('UNKNOWN_STATUS', { pause_status_ids: ['other'] })
  bad('UNKNOWN_PRIORITY', { when: { priority_id: 'other' } })
  bad('UNKNOWN_REQUEST_TYPE', { when: { request_type_id: 'other' } })
  bad('DUPLICATE_EVENT', { finish: ['CREATED'] })
  bad('DUPLICATE_EVENT', { pause_status_ids: ['done'] })
  invalid('OUT_OF_RANGE', {
    calendars: [{ ...input.calendars[0]!, week: [{ weekday: 1, start: '09:00', end: '09:01' }] }],
    policies: [{ ...urgent, target_seconds: 2147483647 }, fallback, first],
  })
})

test('S1-06: повторное открытие и первое завершение зависят от категории исходного статуса', () => {
  const event: ServiceEvent = { kind: 'STATUS', previous: 'TODO', category: 'DONE', status_id: 'done' }
  assert.equal(acceptsEvent(['DONE'], event), true)
  assert.equal(acceptsEvent(['DONE'], { ...event, previous: 'DONE' }), false)
  assert.equal(acceptsEvent(['DONE'], { ...event, category: 'TODO' }), false)
  assert.equal(acceptsEvent(['REOPENED'], event), false)
  assert.equal(acceptsEvent(['REOPENED'], { ...event, previous: 'DONE' }), false)
  assert.equal(acceptsEvent(['REOPENED'], { ...event, previous: 'DONE', category: 'TODO' }), true)
  assert.equal(acceptsEvent(['CREATED'], { ...event, kind: 'CREATED' }), true)
  assert.equal(acceptsEvent(['AGENT_REPLIED'], { ...event, kind: 'CREATED' }), false)
  assert.equal(acceptsEvent([{ status_id: 'done' }], event), true)
  assert.equal(acceptsEvent([{ status_id: 'done' }], { ...event, kind: 'AGENT_REPLIED' }), false)
  assert.equal(acceptsEvent([{ status_id: 'wait' }], event), false)
})
