import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { apiFixture, smoke } from './api.js'
import { provisionCustomers } from './service-customers.js'
import type { PortalCreation, NewPortal } from '../../packages/contracts/src/service.js'
import type { ProjectDetail, Transition } from '../../packages/contracts/src/types.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import type { Tx } from '../../packages/db/src/index.js'
import { createPortal } from '../../packages/domain/src/service-admin.js'
import { addProfile, saveOrg } from '../../packages/domain/src/service-profiles.js'
import { createPortalRequest } from '../../packages/domain/src/service-requests.js'

export async function serviceFixture(
  t: TestContext,
  objects = false,
  ai?: NonNullable<Parameters<typeof apiFixture>[1]>['ai'],
) {
  const f = await apiFixture(t, { objects, ...(ai ? { ai } : {}) })
  const [one, two] = await provisionCustomers(f.db, f.password)
  const admin = await f.login()
  const agent = await f.login('ivan@north.test')
  const customer = await f.login(one.email)
  const second = await f.login(two.email)
  const run = <T>(user_id: string, fn: (tx: Tx, ctx: Context) => Promise<T>) =>
    asMember(f.db, { tenant_id: smoke.north, user_id, trace_id: randomUUID() }, fn)
  const added = await admin.send('/projects', {
    method: 'POST',
    body: { key: 'HELP', kind: 'SERVICE', name: 'Поддержка', template: 'SERVICE' },
  })
  assert.equal(added.statusCode, 201, added.body)
  const project = added.json<ProjectDetail>()
  const project_id = project.id
  const grant = await admin.send('/projects/' + project_id + '/members', {
    method: 'PUT',
    version: project.version,
    body: {
      members: [
        { user_id: smoke.anna, role: 'project_admin' },
        { user_id: smoke.ivan, role: 'agent' },
      ],
    },
  })
  assert.equal(grant.statusCode, 200, grant.body)
  const settings: NewPortal = {
    project_id,
    name: 'Техническая поддержка',
    slug: 'help',
    locale: 'ru',
    theme: '#1253AC',
    enabled: true,
    team_ids: [],
    channels: ['PORTAL', 'EMAIL', 'CHAT', 'WIDGET'],
    assistant: '',
    routes: [],
  }
  const portal = await run(smoke.anna, (tx, ctx) => createPortal(tx, ctx, f.config.SESSION_SECRET, settings))
  const profile = await run(smoke.anna, (tx, ctx) => addProfile(tx, ctx, portal.id, one.id))
  const other = await run(smoke.anna, (tx, ctx) => addProfile(tx, ctx, portal.id, two.id))
  const org = await run(smoke.anna, (tx, ctx) =>
    saveOrg(tx, ctx, portal.id, { name: 'Транспорт', active: true, user_ids: [one.id, two.id] }),
  )
  const kind = portal.services[0]!
  const input: PortalCreation = {
    request_type_id: kind.id,
    form_revision_id: kind.form_revision_id,
    answers: { summary: 'Не открывается заказ', description: 'Нужна помощь с заказом' },
    attachment_ids: [],
  }
  const create = (body = input) => run(one.id, (tx, ctx) => createPortalRequest(tx, ctx, portal.slug, body))
  const done = async (issueId: string) => {
    const path = '/issues/' + issueId
    const issue = await agent.send(path)
    assert.equal(issue.statusCode, 200, issue.body)
    const result = await agent.send(path + '/transitions')
    const arc = result.json<{ data: Transition[] }>().data.find((a) => a.to_status.category === 'DONE')!
    assert.ok(arc)
    const completed = await agent.send(path + '/transitions', {
      method: 'POST',
      version: issue.json().version,
      body: { transition_id: arc.id, fields: { resolution_id: project.resolutions[0]!.id } },
    })
    assert.equal(completed.statusCode, 200, completed.body)
  }
  return {
    ...f,
    admin,
    agent,
    customer,
    second,
    project,
    project_id,
    settings,
    portal,
    org,
    org_id: org.id,
    profile,
    other,
    customer_email: one.email,
    customer_id: one.id,
    second_id: two.id,
    create,
    done,
    input,
    run,
  }
}
