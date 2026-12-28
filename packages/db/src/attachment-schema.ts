import type { ColumnType, Generated, Selectable } from 'kysely'
import type { DB } from './index.js'

type Entity = {
  id: Generated<string>
  tenant_id: string
  version: ColumnType<string, number | string | undefined, number | string>
  created_at: Generated<Date>
}
declare module './index.js' {
  interface DB {
    attachment_objects: Entity & {
      object_key: string
      sha256: string
      expires_at: Generated<Date>
      storage_version: string | null
      upload_key: string | null
      upload_fingerprint: string | null
      action: Generated<'EXPIRE' | 'SCAN' | 'PURGE' | null>
      attempt: Generated<number>
      next_at: Generated<Date>
      lease_id: string | null
      lease_until: Date | null
      purged_at: Date | null
    }
    attachments: Entity & {
      issue_id: string
      comment_id: string | null
      uploader_id: string
      selection_id: string | null
      kind: 'FILE' | 'LINK'
      filename: string
      size_bytes: number | null
      media_type: string | null
      object_key: string | null
      url: string | null
      state: 'PENDING' | 'SCANNING' | 'READY' | 'REJECTED'
      reason:
        'CHECKSUM' | 'TYPE_MISMATCH' | 'INFECTED' | 'EXPIRED' | 'SIZE_MISMATCH' | 'ACCESS_CHANGED' | null
      deleted_at: Date | null
    }
    attachment_holds: Entity & { object_key: string; expires_at: Date }
  }
}
export type AttachmentRow = Selectable<DB['attachments']>
export type StoredObject = Selectable<DB['attachment_objects']>
