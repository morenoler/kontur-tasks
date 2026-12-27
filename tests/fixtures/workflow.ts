import { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture } from './api.js'
import type { ProjectDetail, IssueDetail } from '../../packages/contracts/src/types.js'
import type { SchemeView, WorkflowDraft } from '../../packages/contracts/src/workflows.js'

export const post = (body: unknown = {}, version?: number) => ({
  method: 'POST' as const,
  version,
  body,
  key: randomUUID(),
})
export const patch = (body: unknown, version = 1) => ({ method: 'PATCH' as const, version, body })
export async function setup(t: TestContext, shared = false) {
  const f = await apiFixture(t)
  const anna = await f.login(),
    ivan = await f.login('ivan@north.test')
  async function project(key: string, scheme_id?: string) {
    const result = await anna.send(
      '/projects',
      post({
        key,
        kind: 'SOFTWARE',
        template: 'STANDARD',
        name: 'Команда ' + key,
        management_mode: shared ? 'COMPANY' : 'TEAM',
        scheme_id,
      }),
    )
    assert.equal(result.statusCode, 201, result.body)
    return result.json<ProjectDetail>()
  }
  const p = await project('TEST'),
    root = '/schemes/' + p.scheme_id
  const current = async () => {
    const result = await anna.send(root)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<SchemeView>()
  }
  const draft = async (options: Record<string, unknown> = {}) => {
    const cmd = post(options)
    const result = await anna.send(root + '/drafts', cmd)
    assert.equal(result.statusCode, 201, result.body)
    const d = result.json<WorkflowDraft>()
    assert.equal((await anna.send(root + '/drafts', cmd)).json().id, d.id)
    return d
  }
  const create = async (i: number, target = p, extra: Record<string, unknown> = {}) => {
    const result = await anna.send(
      '/projects/' + target.id + '/issues',
      post({ summary: 'Заявка ' + i, type_id: target.types.find((t) => t.code === 'TASK')!.id, ...extra }),
    )
    assert.equal(result.statusCode, 201, result.body)
    return result.json<IssueDetail>()
  }
  const board = async (target = p) =>
    (await anna.send('/boards/' + target.board_id + '?limit=100')).json<{
      columns: { data: IssueDetail[]; count: number }[]
    }>()
  const status = (code: string) => p.statuses.find((s) => s.code === code)!.id
  return { ...f, anna, ivan, p, root, project, current, draft, create, board, status }
}
