import { deletionJournal } from './deletion-journal.js'
import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, lstat, open, unlink, type FileHandle } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isDeepStrictEqual } from 'node:util'
import pg from 'pg'
import { z } from 'zod'
import { BackupError } from './backup-error.js'
import {
  ObjectDecoder,
  checkDestination,
  objectSummary,
  restoreObjects,
  writeObjects,
  type ObjectReceiver,
} from './backup-files.js'
import { readConfig, type Config } from './config.js'
import { readCatalog } from '../../db/src/catalog.js'
import { assertApplicationRole } from '../../db/src/role.js'

const magic = Buffer.from('KONTUR-DB-1\n')
const saltBytes = 32
const tagBytes = 16
const maxRecord = 8 * 1024 * 1024
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.string().regex(/^\d+$/)
const table = z.strictObject({
  name: z.string().min(1),
  rows: count,
  digest: sha256.nullable(),
  scoped: z.boolean(),
  permissions: z.string(),
})
const stateSchema = z.strictObject({
  tables: z.array(table),
  migrations: z.array(z.strictObject({ name: z.string(), checksum: sha256 })),
  policies: sha256,
  worker: sha256,
})
const manifestSchema = z.strictObject({
  format: z.literal(1),
  postgres: z.literal(17),
  snapshot_at: z.iso.datetime(),
  owner: z.string().min(1),
  application: z.string().min(1),
  dump: z.strictObject({ bytes: z.number().int().positive(), sha256 }),
  state: stateSchema,
  objects: objectSummary,
})

export type BackupManifest = z.infer<typeof manifestSchema>
export interface BackupOptions {
  adminUrl: string
  appUrl: string
  archive: string
  key: Buffer
  pgBin?: string
  sourceObjects?: Config
  restoreObjects?: Config
  deletionJournalUrl?: string
}

export { BackupError }

export function backupConfig(archive: string): BackupOptions {
  const {
    DATABASE_ADMIN_URL: adminUrl,
    DATABASE_URL: appUrl,
    BACKUP_KEY_BASE64: keyText,
    PG_BIN: pgBin,
  } = process.env
  if (!archive || !adminUrl || !appUrl || !keyText) throw new BackupError('INVALID_CONFIG')
  const key = Buffer.from(keyText, 'base64')
  if (key.length !== 32 || key.toString('base64') !== keyText) throw new BackupError('INVALID_CONFIG')
  try {
    const sourceObjects = process.env.S3_BUCKET ? readConfig() : undefined
    const restoreObjects = process.env.RESTORE_S3_BUCKET
      ? readConfig({ ...process.env, S3_BUCKET: process.env.RESTORE_S3_BUCKET })
      : undefined
    return {
      archive,
      adminUrl,
      appUrl,
      key,
      pgBin,
      sourceObjects,
      restoreObjects,
      deletionJournalUrl: process.env.DELETION_JOURNAL_URL,
    }
  } catch {
    throw new BackupError('INVALID_CONFIG')
  }
}

function urls(options: BackupOptions) {
  try {
    const owner = new URL(options.adminUrl)
    const app = new URL(options.appUrl)
    const database = decodeURIComponent(owner.pathname.slice(1))
    const role = decodeURIComponent(app.username)
    const user = decodeURIComponent(owner.username)
    const allowed = ['sslmode', 'sslrootcert', 'sslkey', 'sslcert']
    if (
      options.key.length !== 32 ||
      !options.archive ||
      !owner.password ||
      !user ||
      !role ||
      role === user ||
      !database ||
      !/^[a-zA-Z0-9_.-]+$/.test(database) ||
      [owner, app].some(
        (url) =>
          !['postgres:', 'postgresql:'].includes(url.protocol) ||
          !url.hostname ||
          [...url.searchParams.keys()].some((key) => !allowed.includes(key)),
      )
    )
      throw new Error()
    return { owner, database, role, user }
  } catch {
    throw new BackupError('INVALID_CONFIG')
  }
}

function tool(name: 'pg_dump' | 'pg_restore', options: BackupOptions) {
  const file = process.platform === 'win32' ? name + '.exe' : name
  const directory = options.pgBin || process.env.PG_BIN
  if (directory) return resolve(directory, file)
  const local =
    process.platform === 'win32' ? resolve('.local/pgtools', file) : join('/usr/lib/postgresql/17/bin', file)
  return existsSync(local) ? local : file
}

function pgEnvironment(owner: URL, database: string) {
  const env: NodeJS.ProcessEnv = {
    PGHOST: owner.hostname.replace(/^\[|\]$/g, ''),
    PGPORT: owner.port || '5432',
    PGDATABASE: database,
    PGUSER: decodeURIComponent(owner.username),
    PGPASSWORD: decodeURIComponent(owner.password),
    PGCLIENTENCODING: 'UTF8',
    PGCONNECT_TIMEOUT: '10',
    LC_ALL: 'C',
  }
  for (const key of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  for (const [key, value] of owner.searchParams) env['PG' + key.toUpperCase()] = value
  return env
}

function child(name: 'pg_dump' | 'pg_restore', args: string[], options: BackupOptions, database: string) {
  const { owner } = urls(options)
  const process = spawn(tool(name, options), args, {
    shell: false,
    windowsHide: true,
    env: pgEnvironment(owner, database),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  // Neither tool's raw stderr nor its environment belongs in application logs.
  process.stderr.resume()
  process.stdin.on('error', () => undefined)
  const success = new Promise<boolean>((resolve) => {
    process.once('error', () => resolve(false))
    process.once('close', (code) => resolve(code === 0))
  })
  return { process, success }
}

// The random salt derives a fresh AES key per archive. Each record has an
// independent, monotonically increasing nonce. The encrypted manifest is last.
function archiveKey(key: Buffer, header: Buffer) {
  if (key.length !== 32) throw new BackupError('INVALID_CONFIG')
  return Buffer.from(hkdfSync('sha256', key, header.subarray(magic.length), magic, 32))
}
function nonce(index: number) {
  const value = Buffer.alloc(12)
  value.writeBigUInt64BE(BigInt(index), 4)
  return value
}
async function append(file: FileHandle, data: Buffer) {
  let offset = 0
  while (offset < data.length) {
    const { bytesWritten } = await file.write(data, offset, data.length - offset, null)
    if (!bytesWritten) throw new BackupError('STORAGE_ERROR')
    offset += bytesWritten
  }
}
async function seal(
  file: FileHandle,
  header: Buffer,
  key: Buffer,
  index: number,
  type: 1 | 2 | 3 | 4,
  body: Buffer,
) {
  if (!body.length || body.length > maxRecord) throw new BackupError('STORAGE_ERROR')
  const prefix = Buffer.alloc(5)
  prefix[0] = type
  prefix.writeUInt32BE(body.length, 1)
  const cipher = createCipheriv('aes-256-gcm', key, nonce(index), { authTagLength: tagBytes })
  cipher.setAAD(Buffer.concat([header, prefix]))
  await append(file, Buffer.concat([prefix, cipher.update(body), cipher.final(), cipher.getAuthTag()]))
}

type Verified = { header: Buffer; manifest: BackupManifest }

async function* decrypt(
  file: FileHandle,
  secret: Buffer,
  expected?: Verified,
  receive?: ObjectReceiver,
): AsyncGenerator<Buffer, Verified> {
  const objects = new ObjectDecoder(receive)
  let startedFiles = false
  const { size } = await file.stat()
  let offset = 0
  async function take(length: number) {
    if (offset + length > size) throw new BackupError('INVALID_ARCHIVE')
    const result = Buffer.alloc(length)
    let filled = 0
    while (filled < length) {
      const { bytesRead } = await file.read(result, filled, length - filled, offset)
      if (!bytesRead) throw new BackupError('INVALID_ARCHIVE')
      offset += bytesRead
      filled += bytesRead
    }
    return result
  }
  const header = await take(magic.length + saltBytes)
  if (!header.subarray(0, magic.length).equals(magic) || (expected && !expected.header.equals(header))) {
    throw new BackupError('INVALID_ARCHIVE')
  }
  const key = archiveKey(secret, header)
  const hash = createHash('sha256')
  let bytes = 0
  for (let index = 0; ; index++) {
    const prefix = await take(5)
    const type = prefix[0]
    const length = prefix.readUInt32BE(1)
    if (!length || length > maxRecord || (type !== 1 && type !== 2 && type !== 3 && type !== 4))
      throw new BackupError('INVALID_ARCHIVE')
    const encrypted = await take(length)
    const tag = await take(tagBytes)
    let plaintext: Buffer
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, nonce(index), { authTagLength: tagBytes })
      cipher.setAAD(Buffer.concat([header, prefix]))
      cipher.setAuthTag(tag)
      plaintext = Buffer.concat([cipher.update(encrypted), cipher.final()])
    } catch {
      throw new BackupError('INVALID_ARCHIVE')
    }
    if (type === 3 || type === 4) {
      if (!bytes) throw new BackupError('INVALID_ARCHIVE')
      startedFiles = true
      await objects.accept(type, plaintext)
    } else if (type === 1) {
      if (startedFiles) throw new BackupError('INVALID_ARCHIVE')
      if (!index && plaintext.subarray(0, 5).toString('ascii') !== 'PGDMP')
        throw new BackupError('INVALID_ARCHIVE')
      hash.update(plaintext)
      bytes += length
      yield plaintext
    } else {
      try {
        const manifest = manifestSchema.parse(JSON.parse(plaintext.toString('utf8')))
        if (
          offset !== size ||
          !isDeepStrictEqual(objects.finish(), manifest.objects) ||
          manifest.dump.bytes !== bytes ||
          manifest.dump.sha256 !== hash.digest('hex') ||
          (expected && !isDeepStrictEqual(expected.manifest, manifest))
        )
          throw new Error()
        return { header, manifest }
      } catch {
        throw new BackupError('INVALID_ARCHIVE')
      }
    }
  }
}

async function verify(file: FileHandle, key: Buffer): Promise<Verified> {
  const reader = decrypt(file, key)
  for (;;) {
    const next = await reader.next()
    if (next.done) return next.value
  }
}

async function openArchive(path: string) {
  if (!(await lstat(path)).isFile()) throw new BackupError('INVALID_ARCHIVE')
  return open(path, 'r')
}

export async function inspectBackup(path: string, key: Buffer): Promise<BackupManifest> {
  const file = await openArchive(path)
  try {
    return (await verify(file, key)).manifest
  } finally {
    await file.close()
  }
}

const digested = new Set([
  'tenants',
  'users',
  'memberships',
  'project_members',
  'projects',
  'issue_keys',
  'issue_changes',
  'audit_log',
  'outbox_events',
  'deliveries',
  'processed_events',
  'event_journal',
  'auth_tokens',
  'invitations',
  'lifecycle_events',
  'issue_purges',
  'purged_transitions',
  'issues',
  'attachments',
  'attachment_objects',
  'attachment_holds',
  'worklogs',
])
function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

// Stream critical histories, grants and worker checkpoints in deterministic order.
// Only the hashes and counts enter the manifest, never credentials or recipients.
async function tableDigest(client: pg.Client, name: string) {
  const hash = createHash('sha256')
  await client.query(
    'DECLARE backup_rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS value FROM public.' +
      pg.escapeIdentifier(name) +
      ' t ORDER BY t.id',
  )
  for (;;) {
    const { rows } = await client.query<{ value: string }>('FETCH FORWARD 128 FROM backup_rows')
    for (const row of rows) hash.update(row.value).update('\n')
    if (rows.length < 128) break
  }
  await client.query('CLOSE backup_rows')
  return hash.digest('hex')
}

async function beginSnapshot(client: pg.Client, writable = false) {
  await client.query(`BEGIN ISOLATION LEVEL REPEATABLE READ ${writable ? 'READ WRITE' : 'READ ONLY'};
    SET LOCAL TIME ZONE 'UTC'; SET LOCAL DateStyle TO 'ISO,YMD';
    SET LOCAL lock_timeout='30s'; SET LOCAL search_path=pg_catalog,public`)
  const { rows } = await client.query<{ version: number }>(
    `SELECT current_setting('server_version_num')::int AS version`,
  )
  if (Math.floor(rows[0]!.version / 10000) !== 17) throw new BackupError('UNSUPPORTED_POSTGRES')
}

async function capture(client: pg.Client, role: string): Promise<BackupManifest['state']> {
  await assertApplicationRole(client, role)
  const { rows: migrations } = await client.query<{ name: string; checksum: string }>(
    'SELECT name,checksum FROM public.schema_migrations ORDER BY name',
  )
  const expected = (await readCatalog()).map(({ name, checksum }) => ({ name, checksum }))
  if (!isDeepStrictEqual(migrations, expected)) throw new BackupError('SCHEMA_MISMATCH')
  const { rows: metadata } = await client.query<{
    name: string
    scoped: boolean
    enforced: boolean
    permissions: string
    owned: boolean
  }>(
    `
    SELECT c.relname AS name, c.relowner=current_user::regrole AS owned,
      EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id'
        AND NOT a.attisdropped) AS scoped,
      c.relrowsecurity AND c.relforcerowsecurity AS enforced,
      array_to_string(ARRAY[
        has_table_privilege($1,c.oid,'SELECT'),has_table_privilege($1,c.oid,'INSERT'),
        has_table_privilege($1,c.oid,'UPDATE'),has_table_privilege($1,c.oid,'DELETE'),
        has_table_privilege($1,c.oid,'TRUNCATE'),has_table_privilege($1,c.oid,'TRIGGER')
      ],',') AS permissions
    FROM pg_class c
    WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND NOT c.relispartition
    ORDER BY c.relname
  `,
    [role],
  )
  const tables: BackupManifest['state']['tables'] = []
  for (const { name, scoped, enforced, permissions, owned } of metadata) {
    if (!owned || (scoped && !enforced)) throw new BackupError('ACCESS_MISMATCH')
    const { rows } = await client.query<{ total: string }>(
      'SELECT count(*)::text AS total FROM public.' + pg.escapeIdentifier(name),
    )
    const total = rows[0]!.total
    if (name === 'file_objects' && total !== '0') throw new BackupError('MISSING_OBJECT_BACKUP')
    tables.push({
      name,
      scoped,
      permissions,
      rows: total,
      digest: digested.has(name) ? await tableDigest(client, name) : null,
    })
  }
  const policies = await client.query(`
    SELECT tablename,policyname,permissive,roles::text,cmd,qual,with_check
    FROM pg_policies WHERE schemaname='public' ORDER BY tablename,policyname`)
  const functions = await client.query(
    `
    SELECT proname,pg_get_function_identity_arguments(oid) AS args,prosecdef,
      has_function_privilege($1,oid,'EXECUTE') AS allowed FROM pg_proc
    WHERE pronamespace='public'::regnamespace AND proname IN
      ('active_memberships','invitation_tenant','current_tenant_id','secure_tenant_table')
    ORDER BY proname,args`,
    [role],
  )
  const queue = await client.query(`
    SELECT tenant_id,consumer,state,count(*)::text,max(attempt)
    FROM public.deliveries GROUP BY tenant_id,consumer,state ORDER BY tenant_id,consumer,state`)
  const journal = await client.query(`
    SELECT tenant_id,max(position)::text FROM public.event_journal GROUP BY tenant_id ORDER BY tenant_id`)
  return {
    tables,
    migrations,
    policies: digest([policies.rows, functions.rows]),
    worker: digest([queue.rows, journal.rows]),
  }
}

async function probeIsolation(client: pg.Client, role: string, state: BackupManifest['state']) {
  const { rows: members } = await client.query<{ tenant_id: string; total: string }>(`
    SELECT tenant_id,count(*)::text AS total FROM public.memberships GROUP BY tenant_id ORDER BY tenant_id LIMIT 2`)
  await client.query('SET LOCAL ROLE ' + pg.escapeIdentifier(role))
  await client.query("SELECT set_config('app.tenant_id','',true)")
  for (const item of state.tables.filter((t) => t.scoped && t.permissions.startsWith('t'))) {
    const check = await client.query('SELECT 1 FROM public.' + pg.escapeIdentifier(item.name) + ' LIMIT 1')
    if (check.rowCount) throw new BackupError('ACCESS_MISMATCH')
  }
  for (const { tenant_id, total } of members) {
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant_id])
    const check = await client.query(
      `SELECT count(*)::text AS total, bool_and(tenant_id=$1) AS isolated
      FROM public.memberships`,
      [tenant_id],
    )
    if (check.rows[0]?.total !== total || !check.rows[0]?.isolated) throw new BackupError('ACCESS_MISMATCH')
  }
  await client.query('RESET ROLE')
}

async function writeBackup(options: BackupOptions, file: FileHandle, onSnapshot?: () => Promise<void>) {
  const { database, role, user } = urls(options)
  const client = new pg.Client({ connectionString: options.adminUrl, connectionTimeoutMillis: 10000 })
  try {
    await client.connect()
    await beginSnapshot(client)
    const snapshot = await client.query<{ token: string; at: Date }>(
      'SELECT pg_export_snapshot() AS token, transaction_timestamp() AS at',
    )
    const { token, at } = snapshot.rows[0]!
    const state = await capture(client, role)
    await probeIsolation(client, role, state)
    await onSnapshot?.()
    const header = Buffer.concat([magic, randomBytes(saltBytes)])
    const key = archiveKey(options.key, header)
    const hash = createHash('sha256')
    await append(file, header)
    const { process, success } = child(
      'pg_dump',
      [
        '--format=custom',
        '--no-password',
        '--no-tablespaces',
        '--enable-row-security',
        '--snapshot=' + token,
      ],
      options,
      database,
    )
    process.stdin.end()
    let bytes = 0
    let index = 0
    try {
      for await (const chunk of process.stdout) {
        const part = Buffer.from(chunk)
        hash.update(part)
        bytes += part.length
        await seal(file, header, key, index++, 1, part)
      }
      if (!(await success) || !bytes) throw new BackupError('TOOL_FAILED')
    } finally {
      if (process.exitCode === null) process.kill()
      await success
    }
    const objects = await writeObjects(client, at.toISOString(), options.sourceObjects, (type, body) =>
      seal(file, header, key, index++, type, body),
    )
    const manifest = manifestSchema.parse({
      format: 1,
      postgres: 17,
      snapshot_at: at.toISOString(),
      owner: user,
      application: role,
      dump: { bytes, sha256: hash.digest('hex') },
      state,
      objects,
    })
    await seal(file, header, key, index, 2, Buffer.from(JSON.stringify(manifest)))
    await file.sync()
    await client.query('COMMIT')
    return manifest
  } finally {
    await client.end()
  }
}

export async function createBackup(
  options: BackupOptions,
  onSnapshot?: () => Promise<void>,
): Promise<BackupManifest> {
  urls(options)
  const target = resolve(options.archive)
  if (existsSync(target)) throw new BackupError('ARCHIVE_EXISTS')
  const temporary = target + '.' + randomUUID() + '.tmp'
  const output = await open(temporary, 'wx+', 0o600)
  try {
    const manifest = await writeBackup(options, output, onSnapshot)
    const checked = await verify(output, options.key)
    if (!isDeepStrictEqual(checked.manifest, manifest)) throw new BackupError('INVALID_ARCHIVE')
    await output.close()
    // Atomic publication without replacing a pre-existing archive.
    try {
      await link(temporary, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new BackupError('ARCHIVE_EXISTS')
      throw error
    }
    return manifest
  } finally {
    await output.close()
    await unlink(temporary)
  }
}

async function restoreStream(file: FileHandle, checked: Verified, options: BackupOptions, database: string) {
  const { process, success } = child(
    'pg_restore',
    [
      '--format=custom',
      '--single-transaction',
      '--exit-on-error',
      '--no-password',
      '--no-owner',
      '--no-tablespaces',
      '--dbname=' + database,
    ],
    options,
    database,
  )
  process.stdout.resume()
  try {
    await pipeline(decrypt(file, options.key, checked), process.stdin)
    if (!(await success)) throw new BackupError('TOOL_FAILED')
  } finally {
    if (process.exitCode === null) process.kill()
    await success
  }
}

/** A restored database remains quarantined. No application role gets CONNECT. */
export async function restoreBackup(
  options: BackupOptions,
  target: string,
  onCreated?: () => void,
): Promise<BackupManifest> {
  const { owner, role, user } = urls(options)
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(target) || ['postgres', 'template0', 'template1'].includes(target)) {
    throw new BackupError('INVALID_CONFIG')
  }
  const database = pg.escapeIdentifier(target)
  const file = await openArchive(options.archive)
  const manager = new pg.Client({ connectionString: options.adminUrl, connectionTimeoutMillis: 10000 })
  try {
    // Verify the whole archive before any database is created. During playback
    // authenticate every chunk again from this same open file before releasing it.
    const checked = await verify(file, options.key)
    const { manifest } = checked
    if (manifest.owner !== user || manifest.application !== role) throw new BackupError('ACCESS_MISMATCH')
    const expected = (await readCatalog()).map(({ name, checksum }) => ({ name, checksum }))
    if (!isDeepStrictEqual(expected, manifest.state.migrations)) throw new BackupError('SCHEMA_MISMATCH')
    if (manifest.objects.count) await checkDestination(options.restoreObjects, options.sourceObjects)
    await manager.connect()
    const status = await manager.query(
      `SELECT current_setting('server_version_num')::int AS version,
      EXISTS(SELECT FROM pg_roles WHERE rolname=$1 AND NOT rolsuper AND NOT rolbypassrls) AS ready`,
      [role],
    )
    if (Math.floor(status.rows[0].version / 10000) !== 17) throw new BackupError('UNSUPPORTED_POSTGRES')
    if (!status.rows[0].ready) throw new BackupError('ACCESS_MISMATCH')
    try {
      await manager.query(
        'CREATE DATABASE ' + database + " WITH TEMPLATE template0 ENCODING 'UTF8' ALLOW_CONNECTIONS false",
      )
    } catch (error) {
      if (error instanceof pg.DatabaseError && error.code === '42P04') throw new BackupError('TARGET_EXISTS')
      throw error
    }
    onCreated?.()
    await manager.query(
      'REVOKE CONNECT ON DATABASE ' + database + ' FROM PUBLIC, ' + pg.escapeIdentifier(role),
    )
    await manager.query('ALTER DATABASE ' + database + ' ALLOW_CONNECTIONS true')
    await restoreStream(file, checked, options, target)
    owner.pathname = '/' + target
    const client = new pg.Client({ connectionString: owner.href, connectionTimeoutMillis: 10000 })
    try {
      await client.connect()
      await beginSnapshot(client, true)
      const grants = await client.query(
        "SELECT has_database_privilege($1::name,current_database(),'CONNECT') AS allowed",
        [role],
      )
      if (grants.rows[0].allowed) throw new BackupError('ACCESS_MISMATCH')
      const actual = await capture(client, role)
      if (!isDeepStrictEqual(actual, manifest.state)) throw new BackupError('DATA_MISMATCH')
      await probeIsolation(client, role, actual)
      const journal = await deletionJournal(options.deletionJournalUrl ?? options.adminUrl, client)
      try {
        await restoreObjects(
          client,
          manifest.snapshot_at,
          manifest.objects,
          options.restoreObjects,
          async (receive) => {
            const replay = decrypt(file, options.key, checked, receive)
            while (!(await replay.next()).done) {
              /* The database stream was already restored. */
            }
          },
          journal.apply,
        )
        await journal.verify()
        await client.query('COMMIT')
      } finally {
        await journal.close()
      }
    } finally {
      await client.end()
    }
    return manifest
  } finally {
    await manager.end()
    await file.close()
  }
}

export async function runBackupCli(mode: 'backup' | 'restore', args: string[]) {
  const started = Date.now()
  const trace_id = randomUUID()
  const log = { operation: 'database.' + mode, trace_id, correlation_id: trace_id }
  if (args.length !== (mode === 'backup' ? 1 : 2)) {
    console.error(mode === 'backup' ? 'backup.ts <new-archive>' : 'restore.ts <archive> <new-database>')
    process.exitCode = 2
    return
  }
  try {
    const options = backupConfig(args[0]!)
    const manifest = mode === 'backup' ? await createBackup(options) : await restoreBackup(options, args[1]!)
    console.log(
      JSON.stringify({
        ...log,
        time: new Date().toISOString(),
        severity: 'info',
        result: 'verified',
        duration_ms: Date.now() - started,
        snapshot_at: manifest.snapshot_at,
        tables: manifest.state.tables.length,
        bytes: manifest.dump.bytes,
        objects: manifest.objects.count,
        object_bytes: manifest.objects.mode === 'embedded' ? manifest.objects.bytes : 0,
        quarantined: mode === 'restore',
      }),
    )
  } catch (error) {
    const code =
      error instanceof BackupError
        ? error.code
        : error instanceof pg.DatabaseError
          ? 'DATABASE_ERROR'
          : 'STORAGE_ERROR'
    console.error(
      JSON.stringify({
        ...log,
        time: new Date().toISOString(),
        severity: 'error',
        result: 'failed',
        duration_ms: Date.now() - started,
        code,
      }),
    )
    process.exitCode = 1
  }
}
