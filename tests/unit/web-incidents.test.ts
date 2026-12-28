import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canCloseIncident, publication, alertPath } from '../../apps/web/src/ops-incidents.js'

test('S2-05 закрытие критического инцидента требует оба раздела разбора и последующие действия либо обоснование', () => {
  const review = { timeline: '10:00 сбой', lessons: 'Проверить порог', no_actions_reason: '' }
  const f = { state: 'RECOVERED', severity: 'SEV1', review, actions: [] } as const
  assert.equal(canCloseIncident(f), false)
  assert.equal(canCloseIncident({ ...f, actions: [{}] }), true)
  assert.equal(
    canCloseIncident({ ...f, review: { ...review, no_actions_reason: 'Дублирует прежнюю задачу' } }),
    true,
  )
  assert.equal(
    canCloseIncident({ ...f, actions: [{}], review: { ...review, no_actions_reason: 'Есть задача' } }),
    false,
  )
  assert.equal(
    canCloseIncident({
      ...f,
      severity: 'SEV2',
      review: { ...review, timeline: ' ', no_actions_reason: 'Дубль' },
    }),
    false,
  )
  assert.equal(canCloseIncident({ ...f, severity: 'SEV3' }), true)
  assert.equal(canCloseIncident({ ...f, severity: 'SEV4', state: 'ACKNOWLEDGED' }), false)
})
test('S2-04 уведомления включают только текущие обращения после подтверждения и будущую дату', () => {
  const now = Date.parse('2029-01-01T10:00:00Z')
  const next = '2029-01-01T10:01:00Z'
  const shared = ['A', 'B']
  const publish = (ids: string[], confirmed = true, utc = next) =>
    publication(' Отключение ', utc, ids, shared, confirmed, now)
  assert.deepEqual(publish(['A']), {
    impact: 'Отключение',
    next_update_at: next,
    request_ids: ['A'],
    confirmed: true,
  })
  assert.equal(publish([]), null)
  assert.equal(publish(['A'], false), null)
  assert.equal(publish(['A', 'C']), null)
  assert.equal(publish(['A', 'A']), null)
  assert.equal(publish(['B'], true, new Date(now).toISOString()), null)
  assert.equal(publication('', next, ['A'], shared, true, now), null)
})
test('S2-02 адрес сигналов ограничен организацией и не содержит параметров аутентификации', () => {
  assert.equal(alertPath('org/name'), '/api/v1/tenants/org%2Fname/ops/alerts')
})
