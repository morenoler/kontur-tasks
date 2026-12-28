import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { Idea, NewIdea } from '../../packages/contracts/src/ideas.js'
import type { IssueDetail, ProjectDetail, Transition } from '../../packages/contracts/src/types.js'
import { type Browser, smoke } from './api.js'
import { discoveryFixture } from './discovery.js'
import { call, post } from './service-wire.js'

export const ideaPath = (id: string) => '/ideas/' + id
export function ideaInput(type_id: string): NewIdea {
  return {
    type_id,
    owner_id: smoke.anna,
    title: 'Вернуть повторных покупателей',
    problem: 'Оформление заказа занимает много времени',
    hypothesis: 'Последний адрес пригодится снова',
    expected_effect: 'Сократить время оформления заказа в два раза',
    metric: 'Длительность в секундах',
    target: 90,
    reach: 400,
    impact: 2,
    confidence_pct: 75,
    effort: 3,
  }
}
export async function ideaFixture(t: TestContext) {
  const f = await discoveryFixture(t)
  const list = f.path + '/ideas'
  const input = ideaInput(f.config.types[0]!.id)
  const create = (overrides: Partial<NewIdea> = {}, user = f.admin) =>
    call<Idea>(user, list, post({ ...input, ...overrides }), 201)
  const task = (
    summary: string,
    points: number | null,
    code = 'TASK',
    parent_id?: string,
    project: ProjectDetail = f.project,
  ) =>
    call<IssueDetail>(
      f.admin,
      '/projects/' + project.id + '/issues',
      post({
        summary,
        points,
        type_id: project.types.find((type) => type.code === code)!.id,
        parent_id,
      }),
      201,
    )
  return { ...f, list, input, create, task }
}

export async function transition(user: Browser, issue: IssueDetail, code: string) {
  const path = '/issues/' + issue.id + '/transitions'
  const { data } = await call<{ data: Transition[] }>(user, path)
  const target = data.find((item) => item.to_status.code === code)
  assert.ok(target, 'transition ' + issue.status.code + ' -> ' + code)
  const resolution_id = target.fields.resolution_id?.options[0]?.id
  return call<IssueDetail>(
    user,
    path,
    post({ transition_id: target.id, fields: { resolution_id } }, issue.version),
  )
}
