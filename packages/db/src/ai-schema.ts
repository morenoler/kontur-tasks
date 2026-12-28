import type { ColumnType, Generated } from 'kysely'
import type { AiAction, AiFailure, AiRequest, AiResult, AiReview } from '../../contracts/src/ai-model.js'
import type { AiMode, AiState } from '../../contracts/src/ai-options.js'
import type { ProviderPolicy } from '../../contracts/src/ai-settings.js'

export type AiEntity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, string | number | undefined, string | number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    ai_settings: AiEntity & {
      enabled: boolean
      policy: ProviderPolicy | null
      deployment: string | null
      updated_by: string
    }
    ai_projects: AiEntity & { settings_id: string; project_id: string }
    ai_sessions: AiEntity & {
      actor_id: string
      project_id: string
      settings_id: string
      policy_version: ColumnType<string, string | number, string | number>
      mode: AiMode
      state: AiState
      request: AiRequest | null
      source_hash: string
      review: Omit<AiReview, 'diff'> | null
      failure: AiFailure | null
      expires_at: Date | null
      lease_until: Date | null
      purge_after: Date
    }
    ai_targets: AiEntity & {
      session_id: string
      issue_id: string
      issue_version: ColumnType<string, string | number, string | number>
    }
    ai_proposals: AiEntity & { session_id: string; position: number; action: AiAction | null }
    ai_approvals: AiEntity & {
      session_id: string
      proposal_id: string
      actor_id: string
      digest: string
      result: AiResult
    }
    ai_dialog_charges: AiEntity & { dialog_id: string }
    ai_usage: AiEntity & {
      request_id: string
      channel: 'PORTAL' | 'WORKSPACE'
      model: string
      currency: string
      input_per_million: number
      output_per_million: number
      input_tokens: number | null
      output_tokens: number | null
      metered_at: Date | null
    }
  }
}
