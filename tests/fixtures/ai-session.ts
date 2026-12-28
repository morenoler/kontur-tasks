import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { aiRunner } from '../../apps/worker/src/ai.js'
import type { AiRequest, AiReceipt, AiSession } from '../../packages/contracts/src/ai-model.js'
import type { AiPolicy } from '../../packages/contracts/src/ai-settings.js'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import { smokeProjects as p } from '../../packages/db/src/seed-projects.js'
import { localChat, chatAnswer, type ChatReply } from './ollama.js'
import { aiFixture } from './ai.js'
import { call, post } from './service-wire.js'

export const sessions = '/ai/sessions'
export const byId = (id: string) => sessions + '/' + id
export const notes: Extract<AiRequest, { mode: 'NOTES' }> = {
  mode: 'NOTES',
  targets: { project_id: p.north, type_ids: [p.bug] },
  instruction: 'Выдели пять задач для подключения',
}
export const sampleTasks = (count = 5) => ({
  actions: Array.from({ length: count }, (_, i) => ({
    kind: 'CREATE',
    type_ref: 'T1',
    ref: 'N' + (i + 1),
    parent_ref: null,
    fields: { summary: 'Подключение клиента ' + (i + 1), points: i + 1 },
    missing: ['Исполнитель'],
  })),
})
export const agent = (...ids: string[]): Extract<AiRequest, { mode: 'AGENT' }> => ({
  mode: 'AGENT',
  targets: { project_id: p.north, issue_ids: ids },
  budget: 2,
  commands: ['UPDATE'],
  instruction: 'Уточни названия',
})
export const edits = {
  actions: [
    { kind: 'UPDATE', issue: 'I1', fields: { summary: 'Изменено первое' } },
    { kind: 'UPDATE', issue: 'I2', fields: { summary: 'Изменено второе' } },
  ],
}
export function approve(session: AiSession, selected?: number[]) {
  assert.ok(session.review)
  const { digest, diff } = session.review
  const selected_action_ids = (selected ?? diff.map((_, i) => i)).map((i) => diff[i]!.id)
  const body = { selected_action_ids, digest }
  return { ...post(body, session.version), body }
}

export async function aiDesk(t: TestContext, settings: Partial<AiPolicy> = {}) {
  let answer: ChatReply = () => chatAnswer(sampleTasks())
  const peer = await localChat((packet, res) => answer(packet, res))
  t.after(peer.close)
  const f = await aiFixture(t, peer.origin)
  await f.enable(settings)
  const run = aiRunner(f.db, f.config)
  const add = (summary: string, extra: Record<string, unknown> = {}) =>
    call<IssueDetail>(
      f.anna,
      '/projects/' + p.north + '/issues',
      post({ summary, type_id: p.bug, ...extra }),
      201,
    )
  const issue = (id: string) => call<IssueDetail>(f.anna, '/issues/' + id)
  const start = (req: AiRequest = notes, user = f.anna) => call<AiReceipt>(user, sessions, post(req), 201)
  const read = (id: string, user = f.anna) => call<AiSession>(user, byId(id))
  const generate = async (req: AiRequest = notes, user = f.anna) => {
    const job = await start(req, user)
    assert.equal(job.state, 'CREATED')
    assert.equal(job.version, 1)
    assert.equal(await run(), 1)
    return read(job.id, user)
  }
  return {
    ...f,
    peer,
    run,
    add,
    issue,
    start,
    read,
    generate,
    reply: (fn: ChatReply) => {
      answer = fn
    },
    answer: (value: unknown) => {
      answer = () => chatAnswer(value)
    },
  }
}
