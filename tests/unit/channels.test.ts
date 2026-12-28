import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quietUntil } from '../../packages/domain/src/quiet-hours.js'
import { pushEndpoint } from '../../packages/contracts/src/channels.js'

test('W2-04 X1-07: quiet hours use recipient time and cover both sides of midnight', () => {
  const end = (instant: string, start: string, stop: string, zone = 'Europe/Moscow') =>
    quietUntil(new Date(instant), zone, { start, end: stop })?.toISOString()
  assert.equal(end('2027-01-01T19:00Z', '22:00', '08:00'), '2027-01-02T05:00:00.000Z')
  assert.equal(end('2027-01-02T04:59Z', '22:00', '08:00'), '2027-01-02T05:00:00.000Z')
  assert.equal(end('2027-01-02T05:00Z', '22:00', '08:00'), undefined)
  assert.equal(end('2027-01-02T12:00Z', '12:00', '17:00'), '2027-01-02T14:00:00.000Z')
  assert.equal(end('2027-01-02T09:00Z', '12:00', '17:00'), '2027-01-02T14:00:00.000Z')
  assert.equal(end('2027-03-27T23:30Z', '22:00', '03:15', 'Europe/Berlin'), '2027-03-28T01:15:00.000Z')
  assert.equal(end('2027-10-31T01:10Z', '22:00', '02:15', 'Europe/Berlin'), '2027-10-31T01:15:00.000Z')
  assert.equal(quietUntil(new Date(), 'UTC', null), undefined)
})

test('X1-07 X2-04: push endpoint only accepts an HTTPS browser push service', () => {
  for (const host of [
    'fcm.googleapis.com',
    'updates.push.services.mozilla.com',
    'web.push.apple.com',
    'wns2.notify.windows.com',
  ])
    assert.equal(pushEndpoint.safeParse('https://' + host + '/push/id').success, true)
  for (const endpoint of [
    'http://fcm.googleapis.com/push/id',
    'https://fcm.googleapis.com.example.org/push/id',
    'https://127.0.0.1/push/id',
    'https://fcm.googleapis.com:4000/a',
    'https://user@web.push.apple.com/a',
    'https://web.push.apple.com/a#b',
    'https://web.push.apple.com/',
  ])
    assert.equal(pushEndpoint.safeParse(endpoint).success, false)
})
