import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { IssueDetail, ProjectDetail, Transition } from '../../packages/contracts/src/types.js'
import { seedProjects, smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { apiFixture, type Browser } from './api.js'

const project = '/projects/' + p.north
const post = (body: unknown, version?: number) => ({
  method: 'POST' as const,
  body,
  version,
  key: randomUUID(),
})
const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, body, version, key: randomUUID() })
const members = (add_ids: string[], version = 1, extra: Record<string, unknown> = {}) => ({
  method: 'PUT' as const,
  version,
  body: { add_ids, remove_ids: [], ...extra },
  key: randomUUID(),
})
const dates = { starts_at: '2027-02-01T09:00:00Z', ends_at: '2027-02-15T09:00:00Z' }
const start = (version = 2) => post(dates, version)
const complete = (preview_token: string, version: number, destination: unknown = { kind: 'BACKLOG' }) =>
  post({ preview_token, destination }, version)
async function step(user: Browser, issue: IssueDetail, to: string) {
  const url = '/issues/' + issue.id + '/transitions'
  const tr = (await user.send(url)).json<{ data: Transition[] }>().data.find((t) => t.to_status.code === to)
  assert.ok(tr)
  const r = await user.send(
    url,
    post({ transition_id: tr.id, fields: to === 'DONE' ? { resolution_id: p.fixed } : {} }, issue.version),
  )
  assert.equal(r.statusCode, 200, r.body)
  return r.json<IssueDetail>()
}
async function finish(user: Browser, issue: IssueDetail) {
  for (const code of ['DOING', 'REVIEW', 'DONE']) issue = await step(user, issue, code)
  return issue
}
async function setup(t: TestContext) {
  const f = await apiFixture(t)
  await seedProjects(f.db, f.config)
  const anna = await f.login()
  const ivan = await f.login('ivan@north.test')
  const info = (await anna.send(project)).json<ProjectDetail>()
  const statuses = (category: string) => info.statuses.filter((s) => s.category === category).map((s) => s.id)
  const config = {
    name: 'Сборка продукта',
    kind: 'SCRUM',
    project_id: p.north,
    columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((name) => ({ name, status_ids: statuses(name) })),
  }
  const make = async (extra: Record<string, unknown> = {}) => {
    const r = await anna.send('/boards', post({ ...config, ...extra }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<{ id: string }>().id
  }
  const board = await make()
  const add = async (summary: string, points: number | null = null, extra: Record<string, unknown> = {}) => {
    const r = await anna.send(project + '/issues', post({ type_id: p.bug, summary, points, ...extra }))
    assert.equal(r.statusCode, 201, r.body)
    return r.json<IssueDetail>()
  }
  const plan = async (name: string, board_id = board) => {
    const r = await anna.send('/sprints', post({ board_id, name, goal: 'Стабильная сборка', ...dates }))
    assert.equal(r.statusCode, 201, r.body)
    const url = '/sprints/' + r.json().id
    assert.ok(r.headers.location?.endsWith(url))
    assert.equal(r.json().state, 'PLANNED')
    return url
  }
  const child = info.types.find((x) => x.level === -1)!.id
  const epic = info.types.find((x) => x.level === 1)!.id
  return { ...f, anna, ivan, runtime: f.config, config, make, board, add, plan, child, epic, info }
}

export { project, post, patch, members, dates, start, complete, step, finish, setup }
