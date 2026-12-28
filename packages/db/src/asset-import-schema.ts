import type { Generated, ColumnType } from 'kysely'
import type {} from './index.js'

type RecordBase = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | undefined, string>
  created_at: Generated<Date>
  updated_at: Generated<Date>
  schema_id: string
}
declare module './index.js' {
  interface DB {
    asset_import_sources: RecordBase & {
      name: string
      owner_id: string
      active: Generated<boolean>
    }
    asset_source_keys: RecordBase & {
      source_id: string
      external_id: string
      asset_id: string
    }
  }
}
