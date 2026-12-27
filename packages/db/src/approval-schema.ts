import type { ColumnType, Generated } from 'kysely'
import type { Approval, Vote } from '../../contracts/src/approvals.js'
import type {} from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, number | string | undefined, number | string>
  created_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    approval_rules: Entity & {
      workflow_version_id: string
      status_id: string
      policy: Approval['policy']
      quorum: number
      voters_source: string[]
      approve_transition_id: string
      reject_transition_id: string
      approve_resolution_id: string | null
      reject_resolution_id: string | null
      cancel_transition_ids: string[]
    }
    approvals: Entity & {
      rule_id: string
      issue_id: string
      round: number
      policy: Approval['policy']
      quorum: number
      state: Generated<Approval['state']>
      updated_at: Generated<Date>
      closed_at: Date | null
    }
    approval_voters: Entity & {
      approval_id: string
      user_id: string
      decision: Vote['decision'] | null
      comment: string | null
      voted_at: Date | null
    }
  }
}
