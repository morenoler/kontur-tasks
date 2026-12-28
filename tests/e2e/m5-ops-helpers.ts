import type { Page } from '@playwright/test'
import type { Member } from '../../packages/contracts/src/types.js'
import type { OpsServiceInput, OpsService } from '../../packages/contracts/src/ops-services.js'
import { desk } from './m5-service-helpers.js'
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
