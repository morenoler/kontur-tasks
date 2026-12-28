import { randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { Tx } from '../../packages/db/src/index.js'
import type { OpsServiceInput, OnCallShiftInput } from '../../packages/contracts/src/ops-services.js'
import { defaultEscalation } from '../../packages/contracts/src/ops-options.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import { saveTeam } from '../../packages/domain/src/teams.js'
import { saveOpsService } from '../../packages/domain/src/ops-services.js'
import { smoke } from './api.js'
import { project, put, send } from './service-sla.js'

export const services = '/ops/services'
export const at = (seconds = 0) => new Date(Date.parse('2027-01-11T09:00:00Z') + seconds * 1000)
export const shift = (user_id: string, start: number, end: number, override = false): OnCallShiftInput => ({
  user_id,
  start_at: at(start).toISOString(),
  end_at: at(end).toISOString(),
  time_zone: 'Europe/Moscow',
  override,
})
export async function rosterFixture(t: TestContext) {
  const f = await project(t)
  const tenant_id = smoke.north,
    project_id = f.service.id,
    secret = f.config.SESSION_SECRET
  function run<T>(fn: (tx: Tx, actor: Context) => Promise<T>, user_id: string = smoke.anna) {
    return asMember(f.db, { tenant_id, user_id, trace_id: randomUUID() }, fn)
  }
  const permit = (users: string[], version = 1, id = project_id) =>
    send(
      f.admin,
      '/projects/' + id + '/permission-scheme',
      put(
        {
          bindings: [],
          grants: users.map((user_id) => ({
            subject: { user_id },
            action: 'incident.respond',
            effect: 'ALLOW',
          })),
        },
        version,
      ),
    )
  await permit([smoke.anna, smoke.ivan, smoke.owner])
  const team = await run((tx, actor) =>
    saveTeam(tx, actor, { name: 'Дежурные', member_ids: [smoke.ivan, smoke.owner] }),
  )
  const body = (name: string, overrides: Partial<OpsServiceInput> = {}): OpsServiceInput => ({
    project_id,
    name,
    criticality: 'HIGH',
    owner_id: smoke.anna,
    team_id: team.id,
    dependency_ids: [],
    escalation: { backup_id: smoke.ivan, ...defaultEscalation },
    ...overrides,
  })
  const register = (name: string, overrides?: Partial<OpsServiceInput>) =>
    run((tx, actor) => saveOpsService(tx, actor, body(name, overrides)))
  const linked = async (dependency_ids: string[] = []) => {
    const hidden = await f.create('HIDE')
    await permit([smoke.anna], 1, hidden.id)
    return register('Приватный контур', {
      project_id: hidden.id,
      escalation: { backup_id: smoke.anna, ...defaultEscalation },
      dependency_ids,
    })
  }
  return { ...f, run, permit, team, body, register, linked, secret, tenant_id, project_id }
}
