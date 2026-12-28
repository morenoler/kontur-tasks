import type { ColumnType, Generated, Selectable } from 'kysely'
import type {
  AssetSchemaInput,
  AssetType,
  AssetAttribute,
  AssetInput,
  AssetEvent,
  AssetScalar,
  AssetReturnInput,
} from '../../contracts/src/assets.js'
import type { DB } from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
export type AssetChanges = Record<string, { before: AssetScalar | null; after: AssetScalar | null }>
declare module './index.js' {
  interface DB {
    asset_schemas: Entity & Omit<AssetSchemaInput, 'types'>
    asset_types: Entity & Omit<AssetType, 'id' | 'attributes'> & { schema_id: string }
    asset_attributes: Entity & Omit<AssetAttribute, 'id'> & { type_id: string }
    assets: Entity & AssetInput & { schema_id: string }
    asset_unique_values: Entity & {
      type_id: string
      attribute_id: string
      asset_id: string
      normalized: string
    }
    asset_links: Entity & { source_id: string; target_id: string; kind: string; attribute_id: string | null }
    issue_assets: Entity & { issue_id: string; asset_id: string }
    asset_loans: Entity & {
      asset_id: string
      request_id: string
      recipient_id: string
      asset_key: string
      type_name: string
      issued_by: string
      returned_by: Generated<string | null>
      returned_at: Generated<Date | null>
      disposition: Generated<AssetReturnInput['disposition'] | null>
    }
    asset_history: Entity & { asset_id: string; actor_id: string; action: AssetEvent; changes: AssetChanges }
  }
}
export type AssetRow = Selectable<DB['assets']>
export type AssetSchemaRow = Selectable<DB['asset_schemas']>
export type AssetLoanRow = Selectable<DB['asset_loans']>
