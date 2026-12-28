import type { Generated, ColumnType, Selectable } from 'kysely'
import type { DB } from './index.js'
import type { AttachmentRow } from './attachment-schema.js'
declare module './index.js' {
  interface DB {
    portal_uploads: {
      tenant_id: string
      id: Generated<string>
      version: ColumnType<string, string | number | undefined, string | number>
      created_at: Generated<Date>
      updated_at: Generated<Date>
      brand_id: string
      portal_id: string
      request_id: string | null
      form_revision_id: string | null
      uploader_id: string
      audience: 'CUSTOMER' | 'AGENT'
      filename: string
      media_type: string
      size_bytes: number
      object_key: string
      state: Generated<AttachmentRow['state']>
      reason: AttachmentRow['reason']
      attachment_id: string | null
    }
  }
}
export type StagedUpload = Selectable<DB['portal_uploads']>
