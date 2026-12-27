import type { ColumnType, Generated, Selectable } from 'kysely'
import type { DB } from './index.js'

declare module './index.js' {
  interface DB {
    worklogs: {
      id: Generated<string>
      tenant_id: string
      version: ColumnType<string, number | string | undefined, number | string>
      created_at: Generated<Date>
      updated_at: Generated<Date>
      issue_id: string
      author_id: string
      started_at: Date
      seconds: ColumnType<string, number, number>
      note: string | null
      deleted_at: Date | null
    }
  }
}
export type WorklogRow = Selectable<DB['worklogs']>
