import type { Generated, ColumnType, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { AlertInput } from '../../contracts/src/ops-incidents.js'
type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
type Related = Entity & { service_id: string }
type Card = Related & { issue_id: string; project_id: string; closed_at: Generated<Date | null> }
type Authored = Entity & { author_id: string; incident_id: string }
declare module './index.js' {
  interface DB {
    alert_connections: Related & {
      name: string
      author_id: string
      active: Generated<boolean>
      sealed_key: string
    }
    alert_groups: Related &
      Pick<AlertInput, 'fingerprint' | 'summary' | 'severity'> & {
        first_at: Date
        last_at: Date
        recovered_at: Date | null
        incident_id: string | null
        event_count: Generated<number>
      }
    service_alerts: Related &
      Omit<AlertInput, 'fingerprint' | 'occurred_at'> & {
        connection_id: string
        occurred_at: Date
        group_id: string
        incident_id: string | null
      }
    incident_details: Card & {
      severity: AlertInput['severity']
      started_at: Date
      acknowledged_at: Generated<Date | null>
      acknowledged_by: Generated<string | null>
      recovered_at: Generated<Date | null>
      timeline: Generated<string | null>
      lessons: Generated<string | null>
      no_actions_reason: Generated<string | null>
    }
    incident_requests: Authored & { request_id: string; project_id: string }
    incident_updates: Authored & { impact: string; next_update_at: Date }
    incident_publications: Entity & { update_id: string; request_id: string; comment_id: string }
    incident_actions: Authored & {
      project_id: string
      issue_id: string
      owner_id: string
      title: string
      due_date: string
    }
    problem_details: Card & { root_cause: string; workaround: string }
    problem_incidents: Related & { problem_id: string; incident_id: string }
  }
}
export type IncidentRow = Selectable<DB['incident_details']>
export type GroupRow = Selectable<DB['alert_groups']>
export type ProblemRow = Selectable<DB['problem_details']>
export type SourceRow = Selectable<DB['alert_connections']>
