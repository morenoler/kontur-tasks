import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { type Browser, apiFixture, smoke } from './api.js'
import { provisionCustomers } from './service-customers.js'
import type { Tx } from '../../packages/db/src/index.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type { QueueInput, ServiceQueue } from '../../packages/contracts/src/service-queues.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import { createPortal } from '../../packages/domain/src/service-admin.js'
import { createIssue } from '../../packages/domain/src/issues.js'
import { createComment } from '../../packages/domain/src/comments.js'
import { listTransitions, transitionIssue } from '../../packages/domain/src/transitions.js'
import { startServiceCycles, serviceSla } from '../../packages/domain/src/service-sla.js'

export const queues = '/service/queues',
  settings = '/service/sla'
const byProject = (id: string) => '?project_id=' + id
export const post = (body: unknown) => ({ method: 'POST' as const, body })
export const put = (body: unknown, version: number) => ({ method: 'PUT' as const, body, version })
export async function send<T>(
  user: Browser,
  path: string,
  options?: Parameters<Browser['send']>[1],
  code = 200,
): Promise<T> {
  const result = await user.send(path, options)
  assert.equal(result.statusCode, code, result.statusCode === code ? '' : result.body)
  return code === 204 ? (undefined as T) : result.json<T>()
}
export async function project(t: TestContext) {
  const f = await apiFixture(t)
  const admin = await f.login()
  const agent = await f.login('ivan@north.test')
  const viewer = await f.login('owner@north.test')
  const create = (key: string) =>
    send<ProjectDetail>(
      admin,
      '/projects',
      post({ key, name: 'Поддержка ' + key, kind: 'SERVICE', template: 'SERVICE' }),
      201,
    )
  const service = await create('HELP')
  const members = '/projects/' + service.id + '/members'
  const updated = await send<ProjectDetail>(
    admin,
    members,
    put(
      {
        members: [
          { user_id: smoke.anna, role: 'project_admin' },
          { user_id: smoke.ivan, role: 'agent' },
          { user_id: smoke.owner, role: 'member' },
        ],
      },
      service.version,
    ),
  )
  const input: QueueInput = {
    project_id: service.id,
    parent_id: null,
    position: 1,
    name: 'Не назначены',
    jql: 'assignee IS EMPTY',
    columns: ['key', 'summary', 'RESOLUTION'],
    sla: null,
  }
  const addition = (patch: Partial<QueueInput> = {}) =>
    send<ServiceQueue>(admin, queues, post({ ...input, ...patch }), 201)
  const list = queues + byProject(service.id),
    sla = settings + byProject(service.id)
  return { ...f, admin, agent, viewer, create, addition, service: updated, input, list, sla, members }
}

export async function slaFixture(t: TestContext) {
  const f = await project(t)
  const [customer] = await provisionCustomers(f.db, f.password)
  const tenant_id = smoke.north,
    project_id = f.service.id
  function act<T>(fn: (tx: Tx, actor: Context) => Promise<T>, user_id: string = smoke.ivan) {
    return asMember(f.db, { tenant_id, user_id, trace_id: randomUUID() }, fn)
  }
  const portal = await act(async (tx, actor) => {
    const created = await createPortal(tx, actor, f.config.SESSION_SECRET, {
      project_id,
      slug: 'helpdesk',
      name: 'Поддержка',
      channels: ['PORTAL'],
      routes: [],
      theme: '#123456',
      locale: 'ru',
      team_ids: [],
      assistant: '',
      enabled: true,
    })
    await tx
      .insertInto('customer_profiles')
      .values({ tenant_id, brand_id: created.brand_id, user_id: customer.id })
      .execute()
    return created
  }, smoke.anna)
  const type = portal.services[0]!
  // Дата начала задаётся только для фикстуры. Статусы и комментарии ниже
  // проходят обычные доменные команды с контролем доступа и outbox.
  const ticket = (at: Date, summary = 'Восстановить доступ', priority = 'NORMAL') =>
    act(async (tx, actor) => {
      const issue = await createIssue(
        tx,
        actor,
        project_id,
        {
          summary,
          type_id: type.type_id,
          priority_id: f.service.priorities.find((p) => p.code === priority)!.id,
        },
        { id: randomUUID(), at },
      )
      const request = await tx
        .insertInto('service_requests')
        .values({
          tenant_id,
          project_id,
          brand_id: portal.brand_id,
          portal_id: portal.id,
          issue_id: issue.id,
          request_type_id: type.id,
          requester_id: customer.id,
          channel: 'PORTAL',
          answers: { summary },
          form_revision_id: type.form_revision_id,
          public_summary: summary,
          service_title: type.name,
          public_status: issue.status.name,
          shared_org_id: null,
          created_at: at,
          updated_at: at,
        })
        .returning(['id', 'issue_id'])
        .executeTakeFirstOrThrow()
      await startServiceCycles(tx, actor, request.id)
      return { ...request, key: issue.key }
    }, smoke.anna)
  const status = (issueId: string, code: string) =>
    act(async (tx, actor) => {
      const { version } = await tx
        .selectFrom('issues')
        .select('version')
        .where('id', '=', issueId)
        .executeTakeFirstOrThrow()
      const transition = (await listTransitions(tx, actor, issueId)).data.find(
        (item) => item.to_status.code === code,
      )
      assert.ok(transition, 'Задаче доступен переход в ' + code)
      const resolution_id = transition.fields.resolution_id?.options[0]?.id
      return transitionIssue(
        tx,
        actor,
        issueId,
        { transition_id: transition.id, fields: resolution_id ? { resolution_id } : {} },
        Number(version),
      )
    })
  const comment = (issueId: string, visibility: 'SHARED' | 'INTERNAL' = 'SHARED', userId?: string) =>
    act((tx, actor) => createComment(tx, actor, issueId, { body: 'Ответ на обращение', visibility }), userId)
  const history = (requestId: string, now?: Date) =>
    act(async (tx, actor) => (await serviceSla(tx, actor, requestId, now)).cycles)
  const events = (event: string) =>
    act((tx) => tx.selectFrom('outbox_events').where('event_type', '=', event).selectAll().execute())
  return { ...f, portal, type, act, ticket, status, comment, history, events, customer }
}
