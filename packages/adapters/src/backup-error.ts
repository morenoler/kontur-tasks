export class BackupError extends Error {
  constructor(
    readonly code:
      | 'INVALID_CONFIG'
      | 'INVALID_ARCHIVE'
      | 'ARCHIVE_EXISTS'
      | 'TARGET_EXISTS'
      | 'TOOL_FAILED'
      | 'UNSUPPORTED_POSTGRES'
      | 'SCHEMA_MISMATCH'
      | 'ACCESS_MISMATCH'
      | 'DATA_MISMATCH'
      | 'PURGE_JOURNAL_MISMATCH'
      | 'MISSING_OBJECT_BACKUP'
      | 'DATABASE_ERROR'
      | 'STORAGE_ERROR',
  ) {
    super(code)
  }
}
