import type { TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import type {
  DiscoveryConfig,
  DiscoveryGrant,
  DiscoverySettings,
} from '../../packages/contracts/src/discovery.js'
import type { Tx } from '../../packages/db/src/index.js'
import { asMember, type Context } from '../../packages/domain/src/context.js'
import { apiFixture, smoke } from './api.js'
import { call, post, put } from './service-wire.js'

export const discoveryProject = (key: string) => ({
  name: 'Продукт ' + key,
  key,
  kind: 'DISCOVERY',
  template: 'DISCOVERY',
})
export const contributor: DiscoveryGrant = { user_id: smoke.ivan, role: 'CONTRIBUTOR', allow_create: false }
export const creator: DiscoveryGrant = { user_id: smoke.anna, role: 'CREATOR', allow_create: false }

export async function discoveryFixture(t: TestContext) {
  const f = await apiFixture(t)
  const admin = await f.login()
  const writer = await f.login('ivan@north.test')
  const reader = await f.login('elena@north.test')
  const run = <T>(user_id: string, fn: (tx: Tx, ctx: Context) => Promise<T>) =>
    asMember(f.db, { tenant_id: smoke.north, user_id, trace_id: randomUUID() }, fn)
  const project = await call<ProjectDetail>(admin, '/projects', post(discoveryProject('IDEA')), 201)
  const path = '/projects/' + project.id
  const members = [
    { user_id: smoke.anna, role: 'project_admin' },
    { user_id: smoke.ivan, role: 'viewer' },
    { user_id: smoke.elena, role: 'viewer' },
  ]
  const assigned = await call<ProjectDetail>(admin, path + '/members', put({ members }, project.version))
  const root = path + '/discovery'
  const initial = await call<DiscoveryConfig>(admin, root)
  const settings: DiscoverySettings = { types: initial.types, fields: [], grants: [creator, contributor] }
  const configure = (input: DiscoverySettings, version: number) =>
    call<DiscoveryConfig>(admin, root, put(input, version))
  const config = await configure(settings, initial.version)
  return {
    ...f,
    admin,
    writer,
    reader,
    run,
    project,
    assigned,
    members,
    path,
    root,
    settings,
    configure,
    config,
    initial,
  }
}
