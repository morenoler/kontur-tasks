import type { Page } from '@playwright/test'
import type { Asset, AssetSchema, AssetSchemaInput } from '../../packages/contracts/src/assets.js'
import type { Member } from '../../packages/contracts/src/types.js'
import { desk } from './m5-service-helpers.js'
export async function registry(page: Page, prefix: string, agent = false) {
  const f = await desk(page, prefix)
  const grants = [f.me.user.id]
  if (agent) {
    const members = (await f.call<{ data: Member[] }>('/members?limit=100')).data
    const ivan = members.find((person) => person.email === 'ivan@north.test')!.user_id
    await f.call(
      '/projects/' + f.project.id + '/members',
      'PUT',
      {
        members: [
          { user_id: f.me.user.id, role: 'project_admin' },
          { user_id: ivan, role: 'agent' },
        ],
      },
      f.project.version,
    )
    grants.push(ivan)
  }
  await f.call(
    '/projects/' + f.project.id + '/permission-scheme',
    'PUT',
    {
      bindings: [],
      grants: grants.map((user_id) => ({ subject: { user_id }, effect: 'ALLOW', action: 'asset.write' })),
    },
    1,
  )
  const input: AssetSchemaInput = {
    project_id: f.project.id,
    key: f.key,
    name: 'Оборудование ' + f.key,
    link_kinds: ['USES'],
    types: [
      {
        name: 'Ноутбук',
        key: 'Laptop',
        statuses: ['AVAILABLE', 'ASSIGNED', 'REPAIR', 'RETIRED'],
        attributes: [
          {
            key: 'serial_number',
            name: 'Серийный номер',
            kind: 'TEXT',
            required: true,
            is_unique: true,
            restricted: false,
            options: [],
          },
          {
            key: 'ram_gb',
            name: 'Память',
            kind: 'NUMBER',
            required: false,
            is_unique: false,
            restricted: false,
            options: [],
          },
        ],
      },
    ],
  }
  const schema = () => f.call<AssetSchema>('/asset-schemas', 'POST', input)
  const asset = (schema: AssetSchema, name: string, ram_gb = 16) =>
    f.call<Asset>('/assets', 'POST', {
      type_id: schema.types[0]!.id,
      asset_key: name,
      status: 'AVAILABLE',
      owner_id: null,
      attributes: { serial_number: 'SN' + name, ram_gb },
    })
  return { ...f, input, schema, asset, route: f.path + '/assets' }
}
