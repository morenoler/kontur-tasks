import type { Generated, ColumnType } from 'kysely'
import type { FieldKind, FieldOperation, FieldValue } from '../../contracts/src/fields.js'
import type { ProjectRole } from '../../contracts/src/types.js'
import type {} from './index.js'

type Entity = {
  tenant_id: string
  id: Generated<string>
  version: ColumnType<string, string | undefined, string>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type ValueColumn = ColumnType<FieldValue, string | null, string | null>
declare module './index.js' {
  interface DB {
    custom_fields: Entity & {
      name: string
      project_id: string | null
      kind: FieldKind
      active: Generated<boolean>
      read_roles: ProjectRole[]
      write_roles: ProjectRole[]
    }
    field_contexts: Entity & {
      field_id: string
      project_id: string | null
      type_id: string | null
      default_value: ValueColumn
    }
    screen_fields: Entity & {
      context_id: string
      operation: FieldOperation
      position: number
      required: boolean
    }
    field_options: Entity & { field_id: string; name: string; position: number; active: boolean }
    issue_field_values: Entity & {
      issue_id: string
      field_id: string
      kind: FieldKind
      value: ValueColumn
      text_value: Generated<string | null>
      number_value: Generated<string | null>
      date_value: Generated<string | null>
      instant_value: Generated<Date | null>
      bool_value: Generated<boolean | null>
      user_id: Generated<string | null>
      option_ids: Generated<string[] | null>
    }
  }
}
