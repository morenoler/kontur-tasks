import type { ColumnType, Generated } from 'kysely'
import type { ProjectRole } from '../../contracts/src/types.js'
import type {} from './index.js'

export type AccessRow = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | undefined, string>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type RecordWithName = AccessRow & {
  name: string
  active: Generated<boolean>
}

declare module './index.js' {
  interface DB {
    groups: RecordWithName
    group_members: AccessRow & { group_id: string; user_id: string }
    security_levels: RecordWithName & { project_id: string }
    security_level_members: AccessRow & {
      level_id: string
      user_id: string | null
      group_id: string | null
      role: ProjectRole | null
    }
  }
}
