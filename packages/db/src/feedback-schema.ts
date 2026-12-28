import type { Generated } from 'kysely'
import type { DiscoveryRow } from './discovery-schema.js'
type Scoped = DiscoveryRow & { project_id: string }
declare module './index.js' {
  interface DB {
    feedback_sources: Scoped & { name: string; owner_id: string }
    feedback_items: Scoped & {
      source_id: string
      external_key: string
      submitted_by: string
      import_fingerprint: string
      revision: Generated<number>
      approved_at: Date | null
    }
    feedback_revisions: Scoped & {
      item_id: string
      revision: number
      customer_id: string
      author: string
      organization_id: string
      organization: string
      occurred_at: Date
      body: string
    }
    feedback_readers: DiscoveryRow & { item_id: string; user_id: string }
    feedback_signals: Scoped & { created_by: string; title: string }
    signal_excerpts: Scoped & {
      signal_id: string
      item_id: string
      revision: number
      start_offset: number
      end_offset: number
      position: number
    }
    idea_signals: Scoped & { idea_id: string; signal_id: string }
  }
}
