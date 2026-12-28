import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import type { BatchPage } from '../../packages/contracts/src/batches.js'
import { smoke } from './api.js'
import { setup, post } from './sprints.js'

const selection = (...rows: { id: string; version: number }[]) => ({
  issues: rows.map(({ id, version }) => ({ id, version })),
})
const preview = '/batches/preview'
const path = (plan: { id: string }) => '/batches/' + plan.id
const run = (plan: { id: string }) => path(plan) + '/execute'
const edit = (pick: unknown, parameters: unknown = { flagged: true }) => ({
  operation: 'EDIT',
  selection: pick,
  parameters,
})
const confirm = (version = 1) => post({ confirm: true }, version)
async function batchFixture(t: TestContext) {
  const f = await setup(t)
  const { anna, db } = f
  const grants = async (people: string[] = [smoke.anna, smoke.ivan], version = 1) => {
    const r = await anna.send('/organization/grants', {
      method: 'PUT',
      version,
      body: {
        grants: people.map((user_id) => ({ action: 'bulk.use', effect: 'ALLOW', subject: { user_id } })),
      },
    })
    assert.equal(r.statusCode, 200, r.body)
  }
  await grants()
  const plan = async (input: unknown, user = anna, route = preview) => {
    const res = await user.send(route, post(input))
    assert.equal(res.statusCode, 200, res.body)
    return res.json<BatchPage>()
  }
  const execute = async (p: BatchPage, user = anna) => {
    const res = await user.send(run(p), confirm(p.version))
    assert.equal(res.statusCode, 202, res.body)
    return '/jobs/' + res.json().job_id
  }
  const tick = () => runJobBatch(db, { tenantId: smoke.north })
  const get = async (p: BatchPage, user = anna) => {
    const res = await user.send(path(p))
    assert.equal(res.statusCode, 200, res.body)
    return res.json<BatchPage>()
  }
  return { ...f, grants, plan, execute, tick, get }
}
export { batchFixture, selection, preview, path, run, edit, confirm }
