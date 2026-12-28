import type { Generated, ColumnType, Selectable, Insertable } from 'kysely'
import type { BatchPage, BatchDiff, BatchItem } from '../../contracts/src/batches.js'
import type { DB } from './index.js'
type RecordBase = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | undefined, string>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    batch_plans: RecordBase & {
      actor_id: string
      access_revision: string
      operation: BatchPage['operation']
      parameters: Generated<Record<string, unknown>>
      expires_at: Generated<Date>
      state: Generated<BatchPage['state']>
      job_id: string | null
      import_total: Generated<number>
      import_pending: Generated<number>
      import_success: Generated<number>
      import_failed: Generated<number>
    }
    batch_rows: RecordBase & {
      plan_id: string
      row_number: number
      execution_order: number | null
      parent_row: number | null
      result_version: string | null
      group_id: string
      root: Generated<boolean>
      issue_id: string | null
      expected_version: string | null
      workflow_version_id: string | null
      scheme_version_id: string | null
      project_id: string | null
      command: Record<string, unknown> | null
      preview: BatchDiff | null
      state: Generated<BatchItem['state']>
      error_code: string | null
    }
  }
}
export type Plan = Selectable<DB['batch_plans']>
export type BatchRow = Selectable<DB['batch_rows']>
export type PlannedRow = Omit<Insertable<DB['batch_rows']>, 'tenant_id' | 'plan_id' | 'row_number'>
