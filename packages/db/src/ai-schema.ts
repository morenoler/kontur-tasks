import type { ColumnType, Generated } from 'kysely'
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
  }
}
