import type { Generated, ColumnType } from 'kysely'
import type { FeatureProfile, Resource } from '../../contracts/src/features.js'

type Quantity = ColumnType<string, string | number | undefined, string | number>
type Entity = {
  id: Generated<string>
  tenant_id: string
  version: Quantity
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    tenant_features: Entity & Pick<FeatureProfile, 'profile' | 'modules'>
    quota_counters: Entity & {
      resource: Resource
      used: Quantity
      maximum: ColumnType<string | null, string | number | null | undefined, string | number | null>
    }
    usage_entries: Entity & { resource: Resource; external_ref: string; delta: string; used_after: string }
    quota_files: Entity & { size_bytes: number; object_key: string; refs: Quantity }
  }
}
