import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'

type Compose = (command: string[], input?: string) => string

const positive = z.number().int().positive()
const count = z.number().int().nonnegative()
const sha = z.string().regex(/^[a-f0-9]{64}$/)
const snapshot = z.strictObject({
  fingerprint: sha,
  migrations: positive,
  issue_version: positive,
  expected_text: z.boolean(),
  history: positive,
  members: positive,
  processed: positive,
  position: positive,
  external_attempts: z.literal(1),
  purges: count,
  file: z.strictObject({
    key: z.string().regex(/^[0-9a-f-]{36}\/quarantine\/[0-9a-f-]{36}$/),
    version: z.string().min(1).max(1024),
    bytes: positive,
    sha256: sha,
  }),
})

// Keep all object identifiers, digests of business data and identities out of reports.
export const physicalRecovery = z
  .strictObject({
    last_write_at: z.iso.datetime(),
    restore_point_at: z.iso.datetime(),
    reconciled_at: z.iso.datetime(),
    incident_at: z.iso.datetime(),
    rpo_ms: count,
    rto_ms: positive,
    backup_verified: z.literal(true),
    isolated: z.literal(true),
    restored_version: z.literal(3),
    discarded_version: z.literal(4),
    object_bytes: positive,
    verified_previous_object: z.literal(true),
    history: positive,
    active_members: positive,
    processed_events: positive,
    journal_position: positive,
    purges: count,
    repeated_external_attempts: z.literal(0),
  })
  .refine((r) => {
    const write = Date.parse(r.last_write_at)
    const point = Date.parse(r.restore_point_at)
    const incident = Date.parse(r.incident_at)
    return (
      write <= point &&
      point <= incident &&
      incident - write === r.rpo_ms &&
      Date.parse(r.reconciled_at) - incident === r.rto_ms
    )
  })

export function compareSnapshots(migrations: number, original: unknown, later: unknown, recovered: unknown) {
  const result = z.tuple([snapshot, snapshot, snapshot]).safeParse([original, later, recovered])
  if (!result.success) throw new Error('Invalid physical recovery observations.')
  const [a, b, c] = result.data
  if (
    a.migrations !== migrations ||
    b.migrations !== migrations ||
    a.issue_version !== 3 ||
    !a.expected_text ||
    b.issue_version !== 4 ||
    b.expected_text ||
    b.history !== a.history + 1 ||
    a.fingerprint === b.fingerprint ||
    a.file.key !== b.file.key ||
    a.file.version === b.file.version ||
    a.file.sha256 === b.file.sha256 ||
    !isDeepStrictEqual(a, c)
  )
    throw new Error('PostgreSQL recovery did not reproduce the selected point.')
  return c
}

function parseRow(output: string): unknown {
  try {
    return JSON.parse(output) as unknown
  } catch {
    throw new Error('Missing recovery query result.')
  }
}

export async function rehearseRecovery(compose: Compose, migrations: number) {
  const [probe, query, script] = await Promise.all([
    readFile('infra/recovery-probe.mjs', 'utf8'),
    readFile('infra/backup/rehearsal.sql', 'utf8'),
    readFile('infra/backup/rehearsal.sh', 'utf8'),
  ])
  const primary = ['exec', '-T', '--user', 'postgres', 'db']
  const sql = (input: string) =>
    compose(
      [...primary, 'psql', '-XqAtw', '-v', 'ON_ERROR_STOP=1', '-d', 'kontur_release_test'],
      input,
    ).trim()
  const owner = z
    .strictObject({ tenant_id: z.uuid(), user_id: z.uuid() })
    .parse(
      parseRow(
        sql(
          "SELECT jsonb_build_object('tenant_id',tenant_id,'user_id',user_id) FROM public.memberships WHERE role='owner' AND state='ACTIVE';",
        ),
      ),
    )
  const run = (step: 'before' | 'after' | 'read', input: unknown) => {
    const result = compose(
      ['exec', '-T', 'api', 'node', '--input-type=module', '-', step, JSON.stringify(input)],
      probe,
    )
    if (!result.includes('recovery probe passed')) throw new Error('Missing file probe result.')
  }
  console.log('Taking a physical base backup with delivery paused.')
  compose(['stop', '--timeout', '15', 'worker'])
  compose([
    ...primary,
    'pg_basebackup',
    '--no-password',
    '--pgdata=/rehearsal/base',
    '--checkpoint=fast',
    '--wal-method=stream',
    '--manifest-checksums=SHA256',
  ])
  run('before', owner)
  const acknowledged = Date.now()
  const original = parseRow(sql(query))
  const point = sql("SELECT pg_create_restore_point('kontur_before_incident');")
  if (!/^[0-9A-F]+\/[0-9A-F]+$/.test(point)) throw new Error('Missing PostgreSQL restore point.')
  const restoredAt = Date.now()
  run('after', owner)
  const later = parseRow(sql(query))
  // Wait for the segment containing BOTH changes. Otherwise an incomplete
  // archive could be mistaken for a successful stop at the restore point.
  const wal = sql('SELECT pg_walfile_name(pg_switch_wal());')
  if (!/^[A-F0-9]{24}$/.test(wal)) throw new Error('Invalid WAL segment name.')
  const deadline = Date.now() + 30000
  while (
    sql("SELECT last_archived_wal >= '" + wal + "' AND failed_count = 0 FROM pg_stat_archiver;") !== 't'
  ) {
    if (Date.now() >= deadline) throw new Error('Continuous archive did not catch up.')
    await delay(250)
  }
  console.log('Replaying WAL in an isolated instance and checking the pinned file version.')
  const incident = Date.now()
  const recovered = parseRow(
    compose(
      ['run', '--no-deps', '--rm', '-T', 'recovery'],
      script + "\npsql -XqAtw -v ON_ERROR_STOP=1 <<'INVENTORY'\n" + query + '\nINVENTORY\n',
    ),
  )
  const result = compareSnapshots(migrations, original, later, recovered)
  run('read', result.file)
  const finished = Date.now()
  return physicalRecovery.parse({
    last_write_at: new Date(acknowledged).toISOString(),
    restore_point_at: new Date(restoredAt).toISOString(),
    reconciled_at: new Date(finished).toISOString(),
    incident_at: new Date(incident).toISOString(),
    rpo_ms: incident - acknowledged,
    rto_ms: finished - incident,
    backup_verified: true,
    isolated: true,
    restored_version: result.issue_version,
    discarded_version: 4,
    object_bytes: result.file.bytes,
    verified_previous_object: true,
    history: result.history,
    active_members: result.members,
    processed_events: result.processed,
    journal_position: result.position,
    purges: result.purges,
    repeated_external_attempts: 0,
  })
}
