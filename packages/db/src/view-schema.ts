import type { ColumnType, Generated, Selectable } from 'kysely'
import type { ViewRecord } from '../../contracts/src/views.js'
import type { DB } from './index.js'

declare module './index.js' {
  interface DB {
    saved_views: Omit<ViewRecord, 'id' | 'version' | 'updated_at'> & {
      tenant_id: string
      id: Generated<string>
      version: ColumnType<string, string | undefined, string>
      created_at: Generated<Date>
      updated_at: Generated<Date>
    }
  }
}
export type StoredView = Selectable<DB['saved_views']>
