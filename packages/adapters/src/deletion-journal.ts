import pg from 'pg'
import { BackupError } from './backup-error.js'

type Scope = { id: string; purge_scope: string; purge_count: string }
type Entry = { id: string; ordinal: string; stamp: string; reserved_keys: string[] }
const mismatch = () => new BackupError('PURGE_JOURNAL_MISMATCH')

// A source database or a separately replicated journal must be available.
// Never silently fall back to the journal inside the old snapshot.
export async function deletionJournal(url: string, target: pg.Client) {
  const source = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10000 })
  await source.connect()
  const scopes = 'SELECT id,purge_scope,purge_count FROM public.tenants ORDER BY id'
  const sourceScope = async (expected: Scope) => {
    const {
      rows: [scope],
    } = await source.query<Scope>('SELECT id,purge_scope,purge_count FROM public.tenants WHERE id=$1', [
      expected.id,
    ])
    if (
      !scope ||
      scope.purge_scope !== expected.purge_scope ||
      BigInt(scope.purge_count) < BigInt(expected.purge_count)
    )
      throw mismatch()
    return scope
  }
  async function apply() {
    for (const tenant of (await target.query<Scope>(scopes)).rows) {
      const { purge_count: limit } = await sourceScope(tenant)
      let position = BigInt(tenant.purge_count)
      // Check the end of the existing prefix as well as the tenant lineage.
      if (position > 0n) {
        const last = 'SELECT id FROM public.issue_purges WHERE tenant_id=$1 AND ordinal=$2'
        const args = [tenant.id, tenant.purge_count]
        const prev = await target.query(last, args)
        if (!prev.rowCount || prev.rows[0].id !== (await source.query(last, args)).rows[0]?.id)
          throw mismatch()
      }
      while (position < BigInt(limit)) {
        const { rows } = await source.query<Entry>(
          `SELECT id,ordinal,occurred_at::text AS stamp,reserved_keys
      FROM public.issue_purges WHERE tenant_id=$1 AND ordinal>$2 AND ordinal<=$3 ORDER BY ordinal LIMIT 128`,
          [tenant.id, position.toString(), limit],
        )
        if (!rows.length) throw mismatch()
        for (const row of rows) {
          position++
          if (BigInt(row.ordinal) !== position) throw mismatch()
          await target.query('SELECT public.apply_issue_purge($1,$2,$3,$4)', [
            tenant.id,
            row.id,
            row.stamp,
            row.reserved_keys,
          ])
        }
      }
    }
  }
  async function verify() {
    // A deletion that arrived during a large S3 restore also keeps the target closed.
    for (const tenant of (await target.query<Scope>(scopes)).rows)
      if ((await sourceScope(tenant)).purge_count !== tenant.purge_count) throw mismatch()
  }
  return { apply, verify, close: () => source.end() }
}

// For a physically recovered cluster after WAL replay, or a final check
// immediately before cutover. The caller must have revoked application access.
export async function replayInQuarantine(target: pg.Client, role: string, sourceUrl: string) {
  await target.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
  try {
    const {
      rows: [state],
    } = await target.query(
      `SELECT
   has_database_privilege($1::name,current_database(),'CONNECT') AS open,
   EXISTS(SELECT FROM pg_stat_activity WHERE datname=current_database()
      AND pid<>pg_backend_pid() AND backend_type='client backend') AS busy`,
      [role],
    )
    if (state.open || state.busy) throw new BackupError('ACCESS_MISMATCH')
    const journal = await deletionJournal(sourceUrl, target)
    try {
      await journal.apply()
      await journal.verify()
      await target.query('COMMIT')
    } finally {
      await journal.close()
    }
  } catch (error) {
    await target.query('ROLLBACK')
    throw error
  }
}
