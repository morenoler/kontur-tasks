import assert from 'node:assert/strict'
import { test } from 'node:test'
import { projectViews } from '../../packages/contracts/src/navigation.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { seedProjects, smokeProjects } from '../../packages/db/src/seed-projects.js'
import { apiFixture } from '../fixtures/api.js'

test('B2-03 B2-04 P1-01: the start view follows board settings and enabled reports without losing the saved preference', async (t) => {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const admin = await f.login()
  const user = await f.login('ivan@north.test')
  const id = smokeProjects.north
  const path = '/projects/' + id
  const current = async () => (await user.send(path)).json<ProjectDetail>()
  const project = await current()
  const boardPath = '/boards/' + project.board_id
  const configure = async (backlog: boolean, version: number) => {
    const r = await admin.send(boardPath, {
      method: 'PUT',
      version,
      body: {
        name: 'Заказы',
        kind: 'KANBAN',
        project_id: id,
        layout: { backlog },
        columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((category) => ({
          name: category,
          status_ids: project.statuses.filter((s) => s.category === category).map((s) => s.id),
        })),
      },
    })
    assert.equal(r.statusCode, 200, r.body)
    assert.equal((await current()).backlog_enabled, backlog)
  }
  const profile = async (profile: string, version: number) => {
    const r = await admin.send('/organization/features', { method: 'PUT', version, body: { profile } })
    assert.equal(r.statusCode, 200, r.body)
  }
  const tabs = ['reports', 'backlog', ...projectViews.filter((k) => k !== 'reports' && k !== 'backlog')]
  const change = (start_view: string, version: number) =>
    admin.send(path, { method: 'PATCH', version, body: { navigation: { tabs, start_view } } })
  const effective = async (configured: string, visible: string) => {
    const project = await current()
    assert.deepEqual(project.settings.tabs, tabs)
    assert.equal(project.settings.start_view, configured)
    assert.equal(project.start_view, visible)
    const list = (await user.send('/projects')).json()
    assert.equal(list.data.find((p: ProjectDetail) => p.id === id).start_view, visible)
    const home = (await user.send('/home')).json()
    assert.equal(home.favorites.projects.find((p: ProjectDetail) => p.id === id).start_view, visible)
  }
  assert.equal((await user.send('/favorites/project/' + id, { method: 'PUT' })).statusCode, 204)
  await configure(false, 1)
  assert.equal((await change('backlog', 1)).statusCode, 422)
  await configure(true, 2)
  const saved = await change('backlog', 1)
  assert.equal(saved.statusCode, 200, saved.body)
  await effective('backlog', 'backlog')
  await configure(false, 3)
  await effective('backlog', 'board')
  await configure(true, 4)
  await effective('backlog', 'backlog')
  assert.equal((await change('reports', 2)).statusCode, 200)
  await effective('reports', 'reports')
  await profile('CORE', 1)
  await effective('reports', 'summary')
  await profile('TEAM', 2)
  await effective('reports', 'reports')
  assert.equal((await current()).version, 3)
  await profile('CORE', 3)
  assert.equal((await change('board', 3)).statusCode, 200)
  const blocked = await change('reports', 4)
  assert.equal(blocked.json().code, 'FEATURE_DISABLED')
  await effective('board', 'board')
})
