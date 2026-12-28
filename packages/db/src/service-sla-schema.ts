import type { Generated, ColumnType, Selectable } from 'kysely'
import type {
  QueueInput,
  SlaCalendar,
  SlaCycle,
  SlaMetric,
  SlaPolicy,
} from '../../contracts/src/service-queues.js'
import type { DB } from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    service_queues: Entity &
      QueueInput & { is_default: Generated<boolean>; deleted_at: Generated<Date | null> }
    service_calendars: Entity & { project_id: string; code: string; definition: SlaCalendar }
    sla_policies: Entity & {
      project_id: string
      calendar_id: string
      metric: SlaMetric
      priority: number
      target_seconds: number
      definition: SlaPolicy
    }
    sla_cycles: Entity & {
      project_id: string
      request_id: string
      metric: SlaMetric
      policy_id: string
      cycle_no: number
      state: SlaCycle['state']
      target_seconds: number
      elapsed_seconds: ColumnType<string, string | number | undefined, string | number>
      started_at: Date
      due_at: Date | null
      breached_at: Date | null
      finished_at: Date | null
      next_check_at: Date | null
    }
    sla_intervals: Entity & { cycle_id: string; started_at: Date; ended_at: Date | null }
  }
}
export type QueueRow = Selectable<DB['service_queues']>
export type CycleRow = Selectable<DB['sla_cycles']>
export type SlaRuleRow = Selectable<DB['sla_policies']>
