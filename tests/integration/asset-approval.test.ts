import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { assetFixture } from '../fixtures/assets.js'
import { smoke } from '../fixtures/api.js'
import { post, patch } from '../fixtures/workflow.js'
import { send } from '../fixtures/service-sla.js'
import type { WorkflowDraft } from '../../packages/contracts/src/workflows.js'
import type { PortalRequest } from '../../packages/contracts/src/service.js'
import type { SlaHistory } from '../../packages/contracts/src/service-queues.js'
import type { Transition } from '../../packages/contracts/src/types.js'
import type { Approval } from '../../packages/contracts/src/approvals.js'
import type { Asset, AssetRequest, PersonalAssetLoan } from '../../packages/contracts/src/assets.js'

async function approval(t: TestContext) {
  const f = await assetFixture(t)
  const draft = await send<WorkflowDraft>(f.admin, '/schemes/' + f.project.scheme_id + '/drafts', post(), 201)
  const root = '/drafts/' + draft.id
  const status = (code: string) => f.project.statuses.find((row) => row.code === code)!.id
  const review = draft.graph.states.find((row) => row.status_id === status('WAITING_CUSTOMER'))!
  const arc = (code: string) =>
    draft.graph.transitions.find(
      (row) => row.from_status_id === review.status_id && row.to_status_id === status(code),
    )!.code
  review.approval = {
    policy: 'ALL',
    voters: [smoke.anna],
    approve: { code: arc('IN_PROGRESS') },
    reject: { code: arc('RESOLVED'), resolution_id: f.project.resolutions[0]!.id },
    cancel: [],
  }
  const saved = await send<WorkflowDraft>(f.admin, root, patch({ graph: draft.graph }, draft.version))
  assert.equal((await send<{ valid: boolean }>(f.admin, root + '/validate', post())).valid, true)
  await send(f.admin, root + '/publish', post({}, saved.version))
  const target = await send<Asset>(f.admin, '/assets', post(f.body('LAPTOP-1', 'PRIVATE-SERIAL')), 201)
  const request = await send<PortalRequest>(
    f.customer,
    '/portal/help/requests',
    post({ ...f.input, answers: { ...f.input.answers, summary: 'Нужен ноутбук на время работы' } }),
    201,
  )
  const portal = '/portal/help/requests/' + request.id
  const route = '/service/requests/' + request.id
  const { issue_id } = await send<{ issue_id: string }>(f.agent, route)
  const issue = '/issues/' + issue_id
  const state = async () => await send<{ version: number; status: { code: string } }>(f.agent, issue)
  const arcToReview = (await send<{ data: Transition[] }>(f.agent, issue + '/transitions')).data.find(
    (x) => x.to_status.code === 'WAITING_CUSTOMER',
  )!
  await send(
    f.agent,
    issue + '/transitions',
    post({ transition_id: arcToReview.id, fields: {} }, (await state()).version),
  )
  const approval = (await send<{ data: Approval[] }>(f.admin, issue + '/approvals')).data[0]!
  const decide = (decision: 'APPROVE' | 'REJECT') =>
    send(f.admin, '/approvals/' + approval.id + '/votes', post({ decision }, approval.version))
  const assetUrl = '/assets/' + target.id
  const issueAsset = (code = 200) =>
    send<Asset>(
      f.agent,
      assetUrl + '/loans',
      post({ request_id: request.id, recipient_id: f.customer_id }, 1),
      code,
    )
  const eligible = () => send<{ data: AssetRequest[] }>(f.agent, assetUrl + '/requests')
  return { ...f, target, request, portal, route, issue, issue_id, state, decide, issueAsset, eligible }
}

test('AC-Q2-05 S3-02 · руководитель согласует ноутбук, агент выдаёт его и публикует один ответ, оба SLA закрываются', async (t) => {
  const f = await approval(t)
  await f.issueAsset(409)
  assert.deepEqual((await f.eligible()).data, [])
  await f.decide('APPROVE')
  assert.equal((await f.state()).status.code, 'IN_PROGRESS')
  assert.equal((await f.eligible()).data[0]?.id, f.request.id)
  const loaned = await f.issueAsset()
  assert.equal(loaned.owner_id, f.customer_id)
  assert.equal(loaned.status, 'ASSIGNED')
  assert.equal(loaned.issues.data[0]?.id, f.issue_id)
  const reply = (visibility: 'SHARED' | 'INTERNAL', body: string) =>
    send(f.agent, f.route + '/replies', post({ visibility, body, attachment_ids: [] }), 201)
  await reply('INTERNAL', 'Служебное обсуждение')
  await reply('SHARED', 'Ноутбук выдан')
  await f.done(f.issue_id)
  const { cycles } = await send<SlaHistory>(f.agent, f.route + '/sla')
  assert.deepEqual(
    cycles.map((row) => [row.metric, row.state]),
    [
      ['FIRST_RESPONSE', 'COMPLETED'],
      ['RESOLUTION', 'COMPLETED'],
    ],
  )
  const publicPage = await send<PortalRequest>(f.customer, f.portal)
  assert.deepEqual(
    publicPage.replies.map((r) => r.body),
    ['Ноутбук выдан'],
  )
  assert.equal(JSON.stringify(publicPage).includes('Служебное обсуждение'), false)
  const mine = await send<{ data: PersonalAssetLoan[] }>(f.customer, f.portal + '/loans')
  assert.equal(mine.data.length, 1)
  assert.equal(mine.data[0]?.asset_key, 'LAPTOP-1')
  assert.equal(JSON.stringify(mine).includes('PRIVATE'), false)
  await send(f.second, f.portal, undefined, 404)
  await send(f.second, f.portal + '/loans', undefined, 404)
  await send(f.customer, '/assets/' + f.target.id, undefined, 403)
  await send(f.second, '/assets/' + f.target.id, undefined, 403)
  const rows = await f.run(smoke.anna, (tx) =>
    tx.selectFrom('asset_loans').select('recipient_id').where('asset_id', '=', f.target.id).execute(),
  )
  assert.deepEqual(rows, [{ recipient_id: f.customer_id }])
})

test('S3-02 · после отклонения выдача остаётся заблокированной, владение и версия не меняются', async (t) => {
  const f = await approval(t)
  await f.decide('REJECT')
  assert.equal((await f.state()).status.code, 'RESOLVED')
  await f.issueAsset(409)
  assert.deepEqual((await f.eligible()).data, [])
  const unchanged = await f.run(smoke.anna, (tx) =>
    tx
      .selectFrom('assets')
      .select(['owner_id', 'version'])
      .where('id', '=', f.target.id)
      .executeTakeFirstOrThrow(),
  )
  assert.deepEqual(unchanged, { owner_id: null, version: '1' })
  const transition = async (code: string) => {
    const route = f.issue + '/transitions'
    const arc = (await send<{ data: Transition[] }>(f.agent, route)).data.find(
      (row) => row.to_status.code === code,
    )!
    await send(f.agent, route, post({ transition_id: arc.id, fields: {} }, (await f.state()).version))
  }
  await transition('OPEN')
  await f.issueAsset(409)
  await transition('WAITING_CUSTOMER')
  const latest = (await send<{ data: Approval[] }>(f.admin, f.issue + '/approvals')).data[0]!
  assert.equal(latest.round, 2)
  await send(f.admin, '/approvals/' + latest.id + '/votes', post({ decision: 'APPROVE' }, latest.version))
  assert.equal((await f.issueAsset()).owner_id, f.customer_id)
})
