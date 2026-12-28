import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { smoke } from '../fixtures/api.js'
import { assetFixture } from '../fixtures/assets.js'
import { getAsset, saveAsset } from '../../packages/domain/src/assets.js'
import {
  issueLoan,
  returnLoan,
  listAssetRequests,
  personalAssetLoans,
} from '../../packages/domain/src/asset-loans.js'
import { editIssueAssets, issueAssets } from '../../packages/domain/src/asset-issues.js'

test('AC-S3-01 S3-02 · при двух конкурентных выдачах одна открытая ссуда, 412 и отказ 409 после возврата в ремонт', async (t) => {
  const f = await assetFixture(t)
  const initial = await f.register('IT-1', 'ЛП-0001')
  const request = await f.create()
  const data = { request_id: request.id, recipient_id: f.customer_id }
  const list = await f.run(smoke.ivan, (tx, actor) =>
    listAssetRequests(tx, actor, f.config.SESSION_SECRET, initial.id, { q: request.key }),
  )
  assert.equal(list.data[0]?.id, request.id)
  assert.deepEqual(
    list.data[0]?.recipients.map((user) => user.id),
    [f.customer_id],
  )
  const issue = (userId: string, version = 1) =>
    f.run(userId, (tx, actor) => issueLoan(tx, actor, initial.id, data, version))
  const results = await Promise.allSettled([issue(smoke.anna), issue(smoke.ivan)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const conflict = results.find((r) => r.status === 'rejected')
  assert.equal(conflict?.reason.status, 412)
  const item = await f.run(smoke.ivan, (tx, actor) => getAsset(tx, actor, initial.id))
  assert.equal(item.version, 2)
  assert.equal(item.owner_id, f.customer_id)
  assert.equal(item.status, 'ASSIGNED')
  assert.equal(item.active_loan?.recipient_id, f.customer_id)
  assert.deepEqual(
    item.issues.data.map((issue) => issue.key),
    [request.key],
  )
  const open = () =>
    f.run(smoke.anna, (tx) =>
      tx
        .selectFrom('asset_loans')
        .select('id')
        .where('asset_id', '=', item.id)
        .where('returned_at', 'is', null)
        .execute(),
    )
  assert.equal((await open()).length, 1)
  const hidden = await f.run(smoke.owner, (tx, actor) => getAsset(tx, actor, item.id))
  assert.equal(hidden.owner_id, null)
  assert.equal(hidden.owner_name, null)
  assert.equal(hidden.active_loan, null)
  assert.equal(JSON.stringify(hidden).includes(f.customer_id), false)
  const mine = (userId: string) =>
    f.run(userId, (tx, actor) =>
      personalAssetLoans(tx, actor, f.config.SESSION_SECRET, 'help', request.id, {}),
    )
  const personal = await mine(f.customer_id)
  assert.equal(personal.data[0]?.asset_key, 'IT-1')
  assert.deepEqual(Object.keys(personal.data[0]!).sort(), [
    'asset_key',
    'created_at',
    'returned_at',
    'type_name',
  ])
  await assert.rejects(mine(f.second_id), { code: 'NOT_FOUND' })
  await assert.rejects(
    f.run(f.customer_id, (tx, actor) => getAsset(tx, actor, item.id)),
    { code: 'FORBIDDEN' },
  )
  const closing = { loan_id: item.active_loan!.id, disposition: 'REPAIR' as const }
  const returned = await f.run(smoke.ivan, (tx, actor) => returnLoan(tx, actor, item.id, closing, 2))
  assert.equal(returned.version, 3)
  assert.equal(returned.status, 'REPAIR')
  assert.equal(returned.owner_id, null)
  assert.equal(returned.active_loan, null)
  assert.equal((await open()).length, 0)
  assert.ok((await mine(f.customer_id)).data[0]!.returned_at)
  await assert.rejects(issue(smoke.anna, returned.version), { code: 'CONFLICT', status: 409 })
  await assert.rejects(
    f.run(smoke.ivan, (tx, actor) => returnLoan(tx, actor, item.id, closing, 3)),
    { code: 'CONFLICT' },
  )
  await f.run(smoke.ivan, (tx, actor) => saveAsset(tx, actor, { asset_key: 'IT-NEW' }, item.id, 3))
  assert.equal((await mine(f.customer_id)).data[0]?.asset_key, 'IT-1')
})

test('S3-02 · поле задачи не меняет владельца, выдача сохраняет одну связь и блокирует её удаление до возврата', async (t) => {
  const f = await assetFixture(t)
  const item = await f.run(smoke.anna, (tx, actor) =>
    saveAsset(tx, actor, { ...f.body('IT-2'), owner_id: smoke.ivan }),
  )
  const request = await f.create()
  const key = f.config.SESSION_SECRET
  const issue = await f.run(smoke.anna, (tx) =>
    tx
      .selectFrom('issues')
      .select(['id', 'version'])
      .where('key', '=', request.key)
      .executeTakeFirstOrThrow(),
  )
  const bind = (present: boolean, version: number) =>
    f.run(smoke.ivan, (tx, actor) => editIssueAssets(tx, actor, key, issue.id, item.id, present, version))
  const linked = await bind(true, Number(issue.version))
  assert.equal(linked.data[0]?.owner_id, smoke.ivan)
  assert.equal(linked.data[0]?.version, 2)
  await assert.rejects(bind(true, linked.issue_version), { code: 'CONFLICT' })
  await assert.rejects(bind(false, Number(issue.version)), { code: 'STALE_VERSION' })
  const input = { request_id: request.id, recipient_id: f.customer_id }
  const assigned = await f.run(smoke.ivan, (tx, actor) => issueLoan(tx, actor, item.id, input, 2))
  assert.equal(assigned.issues.data.length, 1)
  const current = await f.run(smoke.ivan, (tx, actor) => issueAssets(tx, actor, key, issue.id, {}))
  assert.equal(current.issue_version, linked.issue_version)
  await assert.rejects(bind(false, current.issue_version), { code: 'CONFLICT' })
  await assert.rejects(
    f.run(smoke.ivan, (tx, actor) => saveAsset(tx, actor, { status: 'AVAILABLE' }, item.id, 3)),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    f.run(smoke.ivan, (tx, actor) => saveAsset(tx, actor, { owner_id: smoke.anna }, item.id, 3)),
    { code: 'CONFLICT' },
  )
  await f.run(smoke.anna, (tx, actor) =>
    returnLoan(tx, actor, item.id, { loan_id: assigned.active_loan!.id, disposition: 'AVAILABLE' }, 3),
  )
  const removed = await bind(false, current.issue_version)
  assert.equal(removed.data.length, 0)
  await assert.rejects(bind(false, removed.issue_version), { code: 'NOT_FOUND' })
})

test('S3-02 · запрещены выдача постороннему, обход через PATCH и назначение списанного объекта', async (t) => {
  const f = await assetFixture(t)
  const item = await f.register('IT-3')
  const request = await f.create()
  const issue = (userId: string, recipient_id: string, version = 1) =>
    f.run(userId, (tx, actor) =>
      issueLoan(tx, actor, item.id, { request_id: request.id, recipient_id }, version),
    )
  await assert.rejects(issue(smoke.owner, f.customer_id), { code: 'FORBIDDEN' })
  await assert.rejects(issue(smoke.ivan, f.second_id), { code: 'NOT_FOUND' })
  await assert.rejects(issue(smoke.ivan, randomUUID()), { code: 'NOT_FOUND' })
  await assert.rejects(
    f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, { status: 'ASSIGNED' }, item.id, 1)),
    { code: 'CONFLICT' },
  )
  await f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, { status: 'RETIRED' }, item.id, 1))
  await assert.rejects(issue(smoke.ivan, f.customer_id, 2), { code: 'CONFLICT' })
  await assert.rejects(
    f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, { status: 'AVAILABLE' }, item.id, 2)),
    { code: 'CONFLICT' },
  )
  await assert.rejects(
    f.run(smoke.anna, (tx) =>
      tx.updateTable('assets').set({ status: 'ASSIGNED' }).where('id', '=', item.id).execute(),
    ),
    { code: '23514' },
  )
  const final = await f.run(smoke.anna, (tx, actor) => getAsset(tx, actor, item.id))
  assert.deepEqual(
    final.history.data.map((row) => row.action),
    ['UPDATED', 'CREATED'],
  )
  assert.deepEqual(final.issues.data, [])
})
