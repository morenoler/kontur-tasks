import type { ColumnType, Generated, Selectable } from 'kysely'
import type {
  EscalationPolicy,
  IncidentEscalation,
  OpsServiceInput,
} from '../../contracts/src/ops-services.js'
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
    services: Entity & Pick<OpsServiceInput, 'project_id' | 'name' | 'criticality' | 'team_id' | 'owner_id'>
    service_dependencies: Entity & { service_id: string; dependency_id: string }
    escalation_policies: Entity & EscalationPolicy & { service_id: string; owner_id: string; team_id: string }
    on_call_shifts: Entity & {
      team_id: string
      user_id: string
      start_at: Date
      end_at: Date
      time_zone: string
      override: boolean
      deleted_at: Generated<Date | null>
    }
    incident_escalations: Entity &
      Pick<IncidentEscalation, 'step' | 'recipient_id' | 'channel' | 'result'> & {
        incident_id: string
        policy_id: string
        actor_id: string
        scheduled_at: Date
        sent_at: Date | null
        processed_at: Date | null
        notification_id: string | null
      }
  }
}
export type OpsServiceRow = Selectable<DB['services']>
export type OnCallShiftRow = Selectable<DB['on_call_shifts']>
export type EscalationRow = Selectable<DB['incident_escalations']>
