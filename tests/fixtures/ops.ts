import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { smoke } from './api.js'
import { serviceFixture } from './service.js'
import { saveTeam } from '../../packages/domain/src/teams.js'
import { saveOpsService } from '../../packages/domain/src/ops-services.js'
import { defaultEscalation } from '../../packages/contracts/src/ops-options.js'
export async function opsFixture(t: TestContext) {
  const f = await serviceFixture(t)
  const elena = await f.login('elena@north.test'),
    owner = await f.login('owner@north.test')
  const member_ids = [smoke.anna, smoke.ivan, smoke.elena, smoke.owner]
  const project = '/projects/' + f.project_id
  const current = await f.admin.send(project)
  const grant = await f.admin.send(project + '/members', {
    method: 'PUT',
    version: current.json().version,
    body: {
      members: member_ids.map((user_id) => ({
        user_id,
        role: user_id === smoke.anna ? 'project_admin' : 'agent',
      })),
    },
  })
  assert.equal(grant.statusCode, 200, grant.body)
  const allowed = await f.admin.send(project + '/permission-scheme', {
    method: 'PUT',
    version: 1,
    body: {
      bindings: [],
      grants: member_ids.map((user_id) => ({
        subject: { user_id },
        effect: 'ALLOW',
        action: 'incident.respond',
      })),
    },
  })
  assert.equal(allowed.statusCode, 200, allowed.body)
  const team = await f.run(smoke.anna, (tx, actor) =>
    saveTeam(tx, actor, { name: 'Дежурная смена', member_ids }),
  )
  const service = await f.run(smoke.anna, (tx, actor) =>
    saveOpsService(tx, actor, {
      project_id: f.project_id,
      name: 'Заказы',
      criticality: 'HIGH',
      team_id: team.id,
      owner_id: smoke.anna,
      dependency_ids: [],
      escalation: { backup_id: smoke.elena, ...defaultEscalation },
    }),
  )
  return { ...f, owner, elena, team, service, team_id: team.id, service_id: service.id }
}
