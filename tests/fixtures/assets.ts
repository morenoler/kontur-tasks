import type { TestContext } from 'node:test'
import type { AssetInput, AssetSchemaInput, AssetKind } from '../../packages/contracts/src/assets.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { assetStates } from '../../packages/contracts/src/asset-options.js'
import { saveAssetSchema } from '../../packages/domain/src/asset-schema.js'
import { saveAsset } from '../../packages/domain/src/assets.js'
import { smoke } from './api.js'
import { serviceFixture } from './service.js'
import { send, put } from './service-sla.js'

export const assetRoot = '/assets'
export const schemaRoot = '/asset-schemas'
const attribute = (key: string, kind: AssetKind, options: string[] = []) => ({
  key,
  name: key,
  kind,
  options,
  required: key === 'serial_number',
  is_unique: key === 'serial_number',
  restricted: key === 'secret',
})
export function assetDefinition(project_id: string): AssetSchemaInput {
  return {
    project_id,
    key: 'IT',
    name: 'Оборудование',
    link_kinds: ['USES', 'DEPENDS'],
    types: [
      {
        key: 'Laptop',
        name: 'Ноутбук',
        statuses: [...assetStates],
        attributes: [
          attribute('serial_number', 'TEXT'),
          attribute('ram_gb', 'NUMBER'),
          attribute('purchased', 'DATE'),
          attribute('encrypted', 'BOOLEAN'),
          attribute('model', 'ENUM', ['A', 'B']),
          attribute('user', 'USER'),
          attribute('related', 'OBJECT'),
          attribute('secret', 'TEXT'),
        ],
      },
      {
        key: 'Screen',
        name: 'Монитор',
        statuses: ['AVAILABLE', 'REPAIR', 'RETIRED'],
        attributes: [attribute('serial_number', 'TEXT')],
      },
    ],
  }
}

export async function assetFixture(t: TestContext) {
  const f = await serviceFixture(t)
  const viewer = await f.login('owner@north.test')
  const base = '/projects/' + f.project_id
  const project = await send<ProjectDetail>(f.admin, base)
  const current = await send<ProjectDetail>(
    f.admin,
    base + '/members',
    put(
      {
        members: [
          { user_id: smoke.anna, role: 'project_admin' },
          { user_id: smoke.ivan, role: 'agent' },
          { user_id: smoke.owner, role: 'viewer' },
        ],
      },
      project.version,
    ),
  )
  const permit = (users: string[], version = 1) =>
    send(
      f.admin,
      base + '/permission-scheme',
      put(
        {
          bindings: [],
          grants: [
            ...users.map((user_id) => ({ subject: { user_id }, effect: 'ALLOW', action: 'asset.write' })),
            ...[smoke.anna, smoke.owner].map((user_id) => ({
              subject: { user_id },
              effect: 'ALLOW',
              action: 'data.export',
            })),
          ],
        },
        version,
      ),
    )
  await permit([smoke.anna, smoke.ivan])
  const definition = assetDefinition(f.project_id)
  const schema = await f.run(smoke.anna, (tx, actor) => saveAssetSchema(tx, actor, definition))
  const laptop = schema.types.find((row) => row.key === 'Laptop')!
  const body = (asset_key: string, serial_number = asset_key): AssetInput => ({
    type_id: laptop.id,
    asset_key,
    status: 'AVAILABLE',
    owner_id: null,
    attributes: { serial_number },
  })
  const register = (asset_key: string, serial_number?: string) =>
    f.run(smoke.anna, (tx, actor) => saveAsset(tx, actor, body(asset_key, serial_number)))
  return { ...f, current, viewer, schema, laptop, definition, permit, body, register }
}
