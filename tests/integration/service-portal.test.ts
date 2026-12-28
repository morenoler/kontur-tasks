import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { serviceFixture } from '../fixtures/service.js'
import { smoke } from '../fixtures/api.js'
import {
  portalRequest,
  servicePortal,
  agentRequestSchema,
  profile,
} from '../../packages/contracts/src/service.js'
const post = (body: unknown) => ({ method: 'POST' as const, body, key: randomUUID() })
const put = (body: unknown, version?: number) => ({ method: 'PUT' as const, body, version })
const patch = (body: unknown, version: number) => ({ method: 'PATCH' as const, body, version })
const root = '/portal/help',
  list = root + '/requests',
  support = '/service/requests/'
test('S1-01 S1-03 S1-04: form validation, private request, search, shared and internal replies, no client flags', async (t) => {
  const f = await serviceFixture(t)
  const { customer, second, agent, admin, input } = f
  const portals = await customer.send('/portal/portals')
  assert.equal(portals.statusCode, 200, portals.body)
  assert.deepEqual(
    portals.json().data.map((v: { slug: string }) => v.slug),
    ['help'],
  )
  assert.equal((await admin.send('/portal/portals')).statusCode, 403)
  assert.equal((await customer.send('/projects')).statusCode, 403)
  const catalog = await customer.send(root + '/catalog')
  assert.equal(catalog.statusCode, 200, catalog.body)
  assert.equal(catalog.json().services[0].summary_key, 'summary')
  assert.equal(catalog.json().services[0].form.revision_id, input.form_revision_id)
  assert.ok(!catalog.body.includes('target'))
  for (const values of [
    { requester_id: f.second_id },
    { answers: {} },
    { answers: { summary: 'Неизвестный вопрос', unknown: 1 } },
    { answers: { summary: 42 } },
  ]) {
    const res = await customer.send(list, post({ ...input, ...values }))
    assert.equal(res.statusCode, 422, res.body)
  }
  const conflict = await customer.send(list, post({ ...input, form_revision_id: randomUUID() }))
  assert.equal(conflict.statusCode, 409, conflict.body)
  assert.equal(conflict.json().code, 'FORM_CHANGED')
  assert.equal((await customer.send(list)).json().data.length, 0)
  const cmd = post(input)
  const created = await customer.send(list, cmd)
  assert.equal(created.statusCode, 201, created.body)
  const card = portalRequest.parse(created.json())
  const path = list + '/' + card.id
  assert.equal(card.url, '/t/north/portal/help/requests/' + card.id)
  assert.deepEqual((await customer.send(list, cmd)).json(), card)
  assert.equal((await second.send(path)).statusCode, 404)
  assert.equal((await second.send(list)).json().data.length, 0)
  assert.equal((await customer.send(support + card.id)).statusCode, 403)
  const staff = await agent.send(support + card.id)
  assert.equal(staff.statusCode, 200, staff.body)
  const issue = agentRequestSchema.parse(staff.json())
  assert.equal(issue.can_note, true)
  assert.equal((await customer.send('/issues/' + issue.issue_id)).statusCode, 403)
  const note = { body: 'Внутренний маркер 62', visibility: 'INTERNAL', attachment_ids: [] }
  const answers = support + card.id + '/replies'
  const hidden = await agent.send(answers, post(note))
  assert.equal(hidden.statusCode, 201, hidden.body)
  assert.deepEqual((await customer.send(path)).json(), card)
  assert.equal((await customer.send(list + '?q=' + encodeURIComponent('маркер'))).json().data.length, 0)
  assert.equal((await customer.send(path + '/replies', post(note))).statusCode, 422)
  const open = await agent.send(answers, post({ ...note, visibility: 'SHARED', body: 'Принято в работу' }))
  assert.equal(open.statusCode, 201, open.body)
  const visible = await customer.send(path)
  assert.equal(visible.json().replies.length, 1)
  assert.equal(visible.json().replies[0].body, 'Принято в работу')
  assert.ok(!visible.body.includes('маркер'))
  assert.equal(visible.json().version, card.version + 1)
  assert.equal((await customer.send(list + '?q=' + encodeURIComponent('ПРИНЯТО'))).json().data.length, 1)
  const response = await customer.send(path + '/replies', post({ body: 'Спасибо!', attachment_ids: [] }))
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.json().replies[1].mine, true)
  const next = await customer.send(list, post(input))
  assert.equal(next.statusCode, 201, next.body)
  const first = (await customer.send(list + '?limit=1')).json()
  assert.equal(first.has_more, true)
  assert.equal(first.data[0].id, next.json().id)
  assert.equal(
    (await customer.send(list + '?limit=1&cursor=' + first.next_cursor)).json().data[0].id,
    card.id,
  )
  assert.equal((await second.send(list + '?limit=1&cursor=' + first.next_cursor)).statusCode, 409)
})
test('S1-03 AC-S1-02: organizations, explicit participants and replays stop resolving after membership removal', async (t) => {
  const f = await serviceFixture(t)
  const { customer, second, agent, admin, org } = f
  const card = await f.create()
  const path = list + '/' + card.id
  assert.equal(
    (await customer.send(path + '/share', put({ shared_org_id: randomUUID() }, card.version))).statusCode,
    422,
  )
  const share = await customer.send(path + '/share', put({ shared_org_id: org.id }, card.version))
  assert.equal(share.statusCode, 200, share.body)
  assert.equal(share.json().shared_org.id, org.id)
  assert.equal((await second.send(path)).statusCode, 200)
  assert.equal(
    (await second.send(path + '/share', put({ shared_org_id: null }, share.json().version))).statusCode,
    403,
  )
  const reply = post({ body: 'Проверяем совместный доступ', attachment_ids: [] })
  assert.equal((await second.send(path + '/replies', reply)).statusCode, 200)
  const changed = await admin.send(
    '/service/organizations/' + org.id,
    put({ name: org.name, active: true, user_ids: [f.customer_id] }, org.version),
  )
  assert.equal(changed.statusCode, 200, changed.body)
  assert.equal((await second.send(path)).statusCode, 404)
  assert.equal((await second.send(path + '/replies', reply)).statusCode, 404)
  assert.equal((await second.send(list)).json().data.length, 0)
  const before = await customer.send(path)
  const member = await agent.send(
    support + card.id + '/share',
    put({ participant_ids: [f.second_id], shared_org_id: org.id }, before.json().version),
  )
  assert.equal(member.statusCode, 200, member.body)
  assert.equal((await second.send(path)).statusCode, 200)
  assert.deepEqual((await customer.send(path)).json(), before.json())
  const revoked = await agent.send(
    support + card.id + '/share',
    put({ participant_ids: [], shared_org_id: null }, member.json().version),
  )
  assert.equal(revoked.statusCode, 200, revoked.body)
  assert.equal((await second.send(path)).statusCode, 404)
})
test('S3-05 AC-S3-03: brand-specific customer history, products, private terms and independent read/write grants', async (t) => {
  const f = await serviceFixture(t)
  const { agent, admin, customer } = f
  const portal = '/service/portals/' + f.portal.id
  const mine = '/service/profiles/' + f.profile.id
  const base = '/service/projects/' + f.project_id + '/portals'
  assert.equal((await agent.send(base)).json().can_manage, false)
  assert.equal((await admin.send(base)).json().can_manage, true)
  const { slug, project_id, ...edit } = f.settings
  assert.equal(slug, f.portal.slug)
  assert.equal(project_id, f.project_id)
  assert.equal((await agent.send(portal, put(edit, f.portal.version))).statusCode, 403)
  const updated = await admin.send(
    portal,
    put({ ...edit, assistant: 'Не показывать клиенту' }, f.portal.version),
  )
  assert.equal(updated.statusCode, 200, updated.body)
  assert.equal((await admin.send(portal, put(edit, f.portal.version))).statusCode, 412)
  const beta = await admin.send(
    '/service/portals',
    post({ ...f.settings, slug: 'other', name: 'Другая служба' }),
  )
  assert.equal(beta.statusCode, 201, beta.body)
  const service = servicePortal.parse(beta.json())
  assert.equal((await customer.send('/portal/other/catalog')).statusCode, 404)
  const added = await admin.send(
    '/service/portals/' + service.id + '/profiles',
    post({ user_id: f.customer_id }),
  )
  assert.equal(added.statusCode, 201, added.body)
  const other = '/service/profiles/' + added.json().id
  assert.equal((await customer.send('/portal/other/catalog')).statusCode, 200)
  const first = await f.create()
  assert.equal((await customer.send('/portal/other/requests/' + first.id)).statusCode, 404)
  assert.equal((await customer.send('/portal/other/requests', post(f.input))).statusCode, 404)
  const privateValue = 'Закрытые условия'
  const record = await admin.send(
    mine,
    patch(
      { products: ['Доставка'], notes: 'Содержимое первой заметки', terms: privateValue },
      f.profile.version,
    ),
  )
  assert.equal(record.statusCode, 200, record.body)
  assert.equal(profile.parse(record.json()).requests![0]!.key, first.key)
  const view = await admin.send(other)
  assert.deepEqual(view.json().requests, [])
  assert.equal(view.json().notes, '')
  assert.equal((await customer.send(mine)).statusCode, 403)
  const spec = await agent.send(mine)
  assert.equal(spec.statusCode, 200, spec.body)
  assert.equal(spec.json().notes, undefined)
  assert.equal((await agent.send(mine, patch({ notes: 'нет' }, spec.json().version))).statusCode, 403)
  const grants = {
    user_id: smoke.ivan,
    grants: [
      { field: 'products', can_read: true, can_write: false },
      { field: 'terms', can_read: false, can_write: true },
    ],
  }
  const granted = await admin.send(portal + '/grants', put(grants))
  assert.equal(granted.statusCode, 200, granted.body)
  assert.deepEqual((await admin.send(portal + '/grants')).json(), granted.json())
  const after = await agent.send(mine)
  assert.deepEqual(after.json().products, ['Доставка'])
  assert.ok(!after.body.includes(privateValue))
  const write = await agent.send(mine, patch({ terms: 'Новые условия' }, after.json().version))
  assert.equal(write.statusCode, 200, write.body)
  assert.ok(!write.body.includes('Новые условия'))
  assert.equal((await admin.send(mine)).json().terms, 'Новые условия')
  assert.equal((await agent.send(mine, patch({ products: [] }, write.json().version))).statusCode, 403)
  const old = await admin.send(portal + '/profiles?limit=1')
  assert.equal(old.json().has_more, true)
  assert.equal((await admin.send(portal + '/profiles?q=second')).json().data.length, 1)
  assert.equal((await admin.send(portal + '/organizations')).json().data[0].id, f.org_id)
  assert.equal((await agent.send(portal + '/organizations')).statusCode, 403)
  for (const path of [
    '/portal/portals',
    '/portal/help/catalog',
    '/portal/other/catalog',
    list,
    list + '/' + first.id,
  ]) {
    const client = await customer.send(path)
    assert.equal(client.statusCode, 200)
    assert.doesNotMatch(client.body, /Новые условия|Содержимое первой заметки|Не показывать клиенту/)
  }
})
