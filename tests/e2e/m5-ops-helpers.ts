import { expect, type APIRequestContext } from '@playwright/test'
import type { AlertInput, AlertResult, AlertSource } from '../../packages/contracts/src/ops-incidents.js'
import { signWebhook } from '../../packages/adapters/src/integration-security.js'
import type { Page } from '@playwright/test'
import type { Member } from '../../packages/contracts/src/types.js'
import type { OpsServiceInput, OpsService } from '../../packages/contracts/src/ops-services.js'
import { btn, desk } from './m5-service-helpers.js'
export { btn, capture } from './m5-service-helpers.js'
export async function roster(page: Page, prefix: string) {
  const f = await desk(page, prefix)
  const { call, me, project, key } = f
  const team = (await call<{ data: Member[] }>('/members?limit=100')).data
  const ivan = team.find((row) => row.email === 'ivan@north.test')!.user_id
  const owner = team.find((row) => row.email === 'owner@north.test')!.user_id
  await call(
    '/projects/' + project.id + '/members',
    'PUT',
    {
      members: [
        { user_id: me.user.id, role: 'project_admin' },
        { user_id: ivan, role: 'agent' },
        { user_id: owner, role: 'member' },
      ],
    },
    project.version,
  )
  await call(
    '/projects/' + project.id + '/permission-scheme',
    'PUT',
    {
      bindings: [],
      grants: [me.user.id, ivan, owner].map((user_id) => ({
        subject: { user_id },
        effect: 'ALLOW',
        action: 'incident.respond',
      })),
    },
    1,
  )
  const support = await call<{ id: string }>('/teams', 'POST', {
    name: 'Дежурные ' + key,
    member_ids: [ivan, owner],
  })
  const input: OpsServiceInput = {
    project_id: project.id,
    name: 'Оплата ' + key,
    criticality: 'HIGH',
    team_id: support.id,
    owner_id: me.user.id,
    escalation: { backup_id: ivan, backup_after_seconds: 300, owner_after_seconds: 600 },
    dependency_ids: [],
  }
  const create = (changes: Partial<OpsServiceInput> = {}) =>
    call<OpsService>('/ops/services', 'POST', { ...input, ...changes })
  return { ...f, support, ivan, owner, input, create, route: f.path + '/ops' }
}

export function alerts(
  request: APIRequestContext,
  base: string,
  source: AlertSource,
  severity: AlertInput['severity'],
) {
  const at = new Date().toISOString()
  return async (external_event_id: string, kind: AlertInput['kind'] = 'FAILURE') => {
    const message: AlertInput = {
      external_event_id,
      kind,
      service_id: source.service_id,
      severity,
      fingerprint: 'checkout-db',
      occurred_at: at,
      summary: 'Недоступен шлюз оплаты',
    }
    const data = Buffer.from(JSON.stringify(message))
    const now = Math.floor(Date.now() / 1000)
    const response = await request.post(base + '/ops/alerts', {
      data,
      headers: {
        'content-type': 'application/json',
        'x-connection-id': source.id,
        'x-timestamp': String(now),
        'x-signature': signWebhook(source.signing_secret!, data, now),
      },
    })
    expect(response.status()).toBe(200)
    return (await response.json()) as AlertResult
  }
}

export async function acknowledgeIncident(page: Page, id: string) {
  const accept = btn(page, 'Принять инцидент')
  await expect(accept).toBeEnabled({ timeout: 15000 })
  const [acknowledged] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/ops/incidents/' + id + '/ack'),
      { timeout: 30000 },
    ),
    accept.press('Enter'),
  ])
  expect(acknowledged.status()).toBe(200)
  expect(await acknowledged.json()).toMatchObject({ id, state: 'ACKNOWLEDGED' })
  await expect(btn(page, 'Отметить восстановление')).toBeEnabled({ timeout: 15000 })
}
