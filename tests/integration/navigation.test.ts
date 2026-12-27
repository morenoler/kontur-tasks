import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apiFixture, smoke } from '../fixtures/api.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'

const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version })
const project = '/projects/' + smokeProjects.north
const me = '/api/v1/me'

test('B2-04 B2-06 A3-04: start tab and view ordering are versioned, shared and project-admin only', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const admin = await f.login()
  const member = await f.login('ivan@north.test')
  const initial = (await admin.send(project)).json()
  const tabs = ['list', 'summary', 'board']
  const navigation = { tabs, start_view: 'board' }
  const command = patch({ navigation })
  assert.equal((await member.send(project, command)).statusCode, 403)
  for (const bad of [
    { tabs, start_view: 'settings' },
    { tabs: ['board', 'list'], start_view: 'list' },
    { tabs: ['board', 'board', 'summary'], start_view: 'board' },
    { tabs: ['list', 'settings', 'summary'], start_view: 'list' },
    { tabs, start_view: 'board', extra: true },
  ])
    assert.equal((await admin.send(project, patch({ navigation: bad }))).statusCode, 422)
  const saved = await admin.send(project, command)
  assert.equal(saved.statusCode, 200, saved.body)
  assert.equal(saved.json().name, initial.name)
  assert.equal(saved.json().version, 2)
  assert.equal(saved.json().start_view, 'board')
  assert.deepEqual(saved.json().settings.tabs, tabs)
  assert.equal((await member.send('/projects')).json().data[0].start_view, 'board')
  assert.deepEqual((await member.send('/projects/by-key/SHOP')).json().settings.tabs, tabs)
  assert.equal((await admin.send(project, patch({ name: 'Старый экран' }))).statusCode, 412)
  const unchanged = await admin.send(project, patch({ navigation }, 2))
  assert.equal(unchanged.json().version, 2)
  const renamed = await admin.send(project, patch({ name: 'Другой заголовок' }, 2))
  assert.equal(renamed.json().version, 3)
  assert.deepEqual(renamed.json().settings.tabs, tabs)
})

test('B2-04 W2-04: personal order, local quiet hours, notification opt-out and partial changes persist per user', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const sections = ['projects', 'favorites', 'home', 'search']
  const quiet_hours = { start: '22:00', end: '07:30' }
  const preferences = { sections, assigned: false, mentions: false, quiet_hours }
  for (const bad of [
    { sections: ['projects', 'home', 'home', 'search'] },
    { sections: ['search', 'home'] },
    { sections: [...sections, 'admin'] },
    { quiet_hours: { start: '24:01', end: '15:00' } },
    { quiet_hours: { start: '8:00', end: '12:00' } },
    { quiet_hours: { start: '08:00', end: '08:00' } },
    { quiet_hours: { ...quiet_hours, timezone: 'UTC' } },
  ])
    assert.equal((await ivan.send(me, patch({ preferences: bad }))).statusCode, 422)
  const save = await ivan.send(me, patch({ timezone: 'Europe/Moscow', preferences }))
  assert.equal(save.statusCode, 200, save.body)
  assert.deepEqual((await ivan.send(me)).json().user.preferences, preferences)
  assert.deepEqual((await anna.send(me)).json().user.preferences, {})
  const assigned = {
    method: 'POST' as const,
    body: { type_id: smokeProjects.bug, summary: 'Звонок', assignee_id: smoke.ivan },
  }
  const issue = (await anna.send(project + '/issues', assigned)).json()
  const comment = {
    method: 'POST' as const,
    body: { body: '@[Иван](user:' + smoke.ivan + ')', visibility: 'SHARED' },
  }
  assert.equal((await anna.send('/issues/' + issue.id + '/comments', comment)).statusCode, 201)
  assert.deepEqual((await ivan.send('/notifications')).json().data, [])
  const clear = await ivan.send(me, patch({ preferences: { assigned: true, quiet_hours: null } }, 2))
  assert.deepEqual(clear.json().user.preferences, { ...preferences, assigned: true, quiet_hours: null })
  await anna.send(project + '/issues', assigned)
  const list = (await ivan.send('/notifications')).json().data
  assert.equal(list.length, 1)
  assert.equal(list[0].kind, 'ASSIGNED')
})
