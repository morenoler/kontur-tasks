import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { checkedParameters, checkGate } from '../../packages/domain/src/ops-change-policy.js'
import type { ChangeParameters } from '../../packages/contracts/src/ops-changes.js'
const author_id = randomUUID(),
  one = randomUUID(),
  two = randomUUID()
const target = { environment: 'prod', artifact_ref: 'shop:2.1.3' }
const request: ChangeParameters = {
  ...target,
  service_id: randomUUID(),
  start_at: '2027-01-21T11:00:00+03:00',
  end_at: '2027-01-21T12:00:00+03:00',
  verification_plan: 'Проверить сервис',
  rollback_plan: 'Восстановить стабильную версию',
  risk: 'HIGH',
  approver_ids: [one, two],
}
const window: Parameters<typeof checkGate>[0] = {
  ...target,
  start_at: new Date(request.start_at),
  end_at: new Date(request.end_at),
  status: 'CHANGE_RESERVED',
  state: 'RESERVED',
  version: 7,
  risk: 'HIGH',
  author_id,
  voters: [one, two].map((user_id) => ({ user_id, decision: 'APPROVE' })),
  eligible: new Set([one, two]),
}

test('S2-06: exactly one or two distinct non-author approvers and a strictly positive UTC interval', () => {
  const ready = checkedParameters(request, author_id)
  assert.equal(ready.start_at, '2027-01-21T08:00:00.000Z')
  assert.equal(ready.end_at, '2027-01-21T09:00:00.000Z')
  for (const approver_ids of [[], [one], [one, one.toUpperCase()], [one, author_id.toUpperCase()]]) {
    assert.throws(() => checkedParameters({ ...request, approver_ids }, author_id), /VALIDATION_ERROR/)
  }
  for (const risk of ['LOW', 'MEDIUM'] as const) {
    assert.throws(() => checkedParameters({ ...request, risk }, author_id), /VALIDATION_ERROR/)
    assert.equal(checkedParameters({ ...request, risk, approver_ids: [one] }, author_id).risk, risk)
  }
  for (const end_at of ['2027-01-21T08:00:00Z', '2027-01-21T07:59:59Z', 'invalid']) {
    assert.throws(() => checkedParameters({ ...request, end_at }, author_id), /VALIDATION_ERROR/)
  }
})
test('AC-S2-02: gate includes the first instant and excludes the precise end of the approved window', () => {
  const at = (date: Date) => checkGate(window, target, date)
  assert.equal(at(new Date(+window.start_at - 1)).reason, 'TOO_EARLY')
  const approved = { version: 7, allowed: true, reason: 'APPROVED', valid_until: window.end_at.toISOString() }
  assert.deepEqual(at(window.start_at), approved)
  assert.deepEqual(at(new Date(+window.end_at - 1)), approved)
  assert.deepEqual(at(window.end_at), { version: 7, allowed: false, reason: 'EXPIRED', valid_until: null })
  assert.equal(at(new Date('invalid')).reason, 'CHECK_FAILED')
})
test('S2-06: changed version, wrong environment, outdated workflow and withdrawn approvals block execution', () => {
  const testGate = (patch: Partial<typeof window>, what = target) =>
    checkGate({ ...window, ...patch }, what, window.start_at)
  assert.equal(testGate({}, { ...target, artifact_ref: 'shop:2.1.4' }).reason, 'ARTIFACT_MISMATCH')
  assert.equal(testGate({}, { ...target, environment: 'uat' }).reason, 'ENVIRONMENT_MISMATCH')
  assert.equal(testGate({ status: 'CHANGE_REVIEW' }).reason, 'NOT_RESERVED')
  assert.equal(testGate({ state: 'PENDING' }).allowed, false)
  assert.equal(testGate({ state: 'RUNNING' }).reason, 'ALREADY_STARTED')
  assert.equal(testGate({ author_id: one }).reason, 'APPROVALS_INVALID')
  assert.equal(testGate({ eligible: new Set([one]) }).reason, 'APPROVALS_INVALID')
  assert.equal(testGate({ voters: [window.voters[0]!, window.voters[0]!] }).allowed, false)
  assert.equal(testGate({ voters: [window.voters[0]!, { user_id: two, decision: 'REJECT' }] }).allowed, false)
})
