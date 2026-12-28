import type { ColumnType } from 'kysely'
import type { DialogueState, DialogueReason } from '../../contracts/src/portal-dialogues.js'
import type { AiEntity } from './ai-schema.js'

declare module './index.js' {
  interface DB {
    service_dialogues: AiEntity & {
      brand_id: string
      portal_id: string
      project_id: string
      request_type_id: string
      form_revision_id: string
      customer_id: string
      state: DialogueState
      reason: DialogueReason | null
      turn_count: number
      policy_version: ColumnType<string | null, string | number | null, string | number | null>
      deadline: Date | null
      purge_after: Date
      request_id: string | null
    }
    service_dialogue_turns: AiEntity & {
      dialogue_id: string
      position: number
      question: string | null
      candidate_ids: string[]
      quote: string | null
      article_id: string | null
      revision_id: string | null
    }
  }
}
