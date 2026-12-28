import { createHash } from 'node:crypto'
import { GetBucketVersioningCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3'
import type pg from 'pg'
import { z } from 'zod'
import { BackupError } from './backup-error.js'
import type { Config } from './config.js'
import { objectClient, privateStore, type ObjectStore } from './objects.js'

const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const descriptor = z
  .strictObject({
    id: z.uuid(),
    tenant_id: z.uuid(),
    object_key: z.string().min(1).max(1024),
    storage_version: z
      .string()
      .min(1)
      .max(1024)
      .refine((v) => v !== 'null'),
    size_bytes: z
      .number()
      .int()
      .min(1)
      .max(25 * 1024 * 1024),
    sha256,
  })
  .refine((v) => v.object_key.startsWith(v.tenant_id + '/quarantine/'))
type Descriptor = z.infer<typeof descriptor>
export type ObjectReceiver = (entry: Descriptor, data: Buffer) => Promise<void>
export const objectSummary = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('none'), count: z.literal(0) }),
  z.strictObject({
    mode: z.literal('embedded'),
    count: z.number().int().positive(),
    bytes: z.number().int().positive(),
    sha256,
  }),
])

// A descriptor immediately precedes its chunks. The final manifest commits to
// the ordered, length-delimited list, without a limit on the number of objects.
export class ObjectIndex {
  private hash = createHash('sha256')
  private count = 0
  private bytes = 0
  private previous = ''
  add(file: Descriptor) {
    if (file.id <= this.previous) throw new BackupError('INVALID_ARCHIVE')
    this.previous = file.id
    const json = Buffer.from(JSON.stringify(file))
    this.hash.update(json).update('\n')
    this.count++
    this.bytes += file.size_bytes
    return json
  }
  finish(): z.infer<typeof objectSummary> {
    return this.count
      ? { mode: 'embedded', count: this.count, bytes: this.bytes, sha256: this.hash.digest('hex') }
      : { mode: 'none', count: 0 }
  }
}

export class ObjectDecoder {
  private index = new ObjectIndex()
  private current?: {
    file: Descriptor
    remaining: number
    hash: ReturnType<typeof createHash>
    chunks: Buffer[]
  }
  constructor(private receive?: ObjectReceiver) {}
  async accept(type: number, body: Buffer) {
    if (type === 3) {
      if (this.current) throw new BackupError('INVALID_ARCHIVE')
      let file: Descriptor
      try {
        file = descriptor.parse(JSON.parse(body.toString('utf8')))
      } catch {
        throw new BackupError('INVALID_ARCHIVE')
      }
      this.index.add(file)
      this.current = { file, remaining: file.size_bytes, hash: createHash('sha256'), chunks: [] }
      return
    }
    const active = this.current
    if (!active || body.length > active.remaining) throw new BackupError('INVALID_ARCHIVE')
    active.hash.update(body)
    active.remaining -= body.length
    if (this.receive) active.chunks.push(body)
    if (!active.remaining) {
      if (active.hash.digest('hex') !== active.file.sha256) throw new BackupError('INVALID_ARCHIVE')
      if (this.receive) await this.receive(active.file, Buffer.concat(active.chunks))
      this.current = undefined
    }
  }
  finish() {
    if (this.current) throw new BackupError('INVALID_ARCHIVE')
    return this.index.finish()
  }
}

async function* entries(client: pg.Client, at: string) {
  // Never omit a live reference, even if a damaged database marks the object
  // as purged. A reservation with no uploaded bytes needs only its DB row.
  await client.query(
    `DECLARE backup_objects NO SCROLL CURSOR FOR
    SELECT o.id, o.tenant_id, o.object_key, o.storage_version,
      CASE WHEN o.purged_at IS NULL AND min(a.size_bytes) IS NULL THEN o.retained_bytes
           WHEN o.purged_at IS NULL AND min(a.size_bytes)=max(a.size_bytes)
           THEN min(a.size_bytes) END AS size_bytes, o.sha256
    FROM public.attachment_objects o LEFT JOIN public.attachments a USING (tenant_id,object_key)
    GROUP BY o.id
    HAVING bool_or(a.deleted_at IS NULL AND (a.state IN ('READY','SCANNING')
            OR (a.state='PENDING' AND o.storage_version IS NOT NULL)))
       OR EXISTS (SELECT FROM public.attachment_holds h WHERE h.tenant_id=o.tenant_id
            AND h.object_key=o.object_key AND h.expires_at > $1::timestamptz)
    ORDER BY o.id`,
    [at],
  )
  for (;;) {
    const { rows } = await client.query('FETCH FORWARD 128 FROM backup_objects')
    for (const row of rows) {
      const parsed = descriptor.safeParse(row)
      if (!parsed.success) throw new BackupError('MISSING_OBJECT_BACKUP')
      yield parsed.data
    }
    if (rows.length < 128) break
  }
  await client.query('CLOSE backup_objects')
}

export async function writeObjects(
  client: pg.Client,
  at: string,
  config: Config | undefined,
  send: (type: 3 | 4, body: Buffer) => Promise<void>,
) {
  const index = new ObjectIndex()
  let store: ObjectStore | undefined
  try {
    for await (const file of entries(client, at)) {
      if (!config) throw new BackupError('MISSING_OBJECT_BACKUP')
      store ??= privateStore(config)
      const data = await store
        .get(file.object_key, file.storage_version, file.size_bytes, file.sha256)
        .catch(() => {
          throw new BackupError('MISSING_OBJECT_BACKUP')
        })
      await send(3, index.add(file))
      const size = 4 * 1024 * 1024
      for (let start = 0; start < data.length; start += size)
        await send(4, data.subarray(start, start + size))
    }
    return index.finish()
  } finally {
    store?.close()
  }
}

export async function checkDestination(target?: Config, source?: Config) {
  if (!target) throw new BackupError('MISSING_OBJECT_BACKUP')
  if (target.S3_BUCKET === source?.S3_BUCKET && target.S3_ENDPOINT === source.S3_ENDPOINT)
    throw new BackupError('TARGET_EXISTS')
  const client = objectClient(target)
  try {
    const Bucket = target.S3_BUCKET
    const status = await client.send(new GetBucketVersioningCommand({ Bucket }))
    if (status.Status !== 'Enabled') throw new BackupError('INVALID_CONFIG')
    const found = await client.send(new ListObjectVersionsCommand({ Bucket, MaxKeys: 1 }))
    if (found.Versions?.length || found.DeleteMarkers?.length || found.IsTruncated)
      throw new BackupError('TARGET_EXISTS')
  } finally {
    client.destroy()
  }
}

export async function restoreObjects(
  client: pg.Client,
  at: string,
  summary: z.infer<typeof objectSummary>,
  target: Config | undefined,
  replay: (receive: ObjectReceiver) => Promise<void>,
  applyDeletions: () => Promise<void>,
) {
  const actual = new ObjectIndex()
  for await (const file of entries(client, at)) actual.add(file)
  const comparison = actual.finish()
  if (
    comparison.count !== summary.count ||
    (comparison.mode === 'embedded' &&
      summary.mode === 'embedded' &&
      (comparison.sha256 !== summary.sha256 || comparison.bytes !== summary.bytes))
  )
    throw new BackupError('DATA_MISMATCH')
  // Validate the snapshot first. Apply the newer journal before writing any bytes.
  await applyDeletions()
  if (summary.mode === 'none') return
  if (!target) throw new BackupError('MISSING_OBJECT_BACKUP')
  const store = privateStore(target)
  try {
    await replay(async (entry, data) => {
      const erased = await client.query(
        `UPDATE public.attachment_objects o
        SET action=NULL,purged_at=clock_timestamp(),storage_version=NULL,lease_id=NULL,lease_until=NULL
        WHERE o.tenant_id=$1 AND o.id=$2 AND o.action='PURGE' AND o.retained_bytes IS NOT NULL
          AND NOT EXISTS (SELECT FROM public.attachments a WHERE a.tenant_id=o.tenant_id
            AND a.object_key=o.object_key AND a.deleted_at IS NULL AND a.state<>'REJECTED')
          AND NOT EXISTS (SELECT FROM public.attachment_holds h WHERE h.tenant_id=o.tenant_id
            AND h.object_key=o.object_key AND h.expires_at>clock_timestamp())`,
        [entry.tenant_id, entry.id],
      )
      if (erased.rowCount) return
      const version = await store.put(entry.object_key, data, entry.sha256)
      await store.get(entry.object_key, version, entry.size_bytes, entry.sha256)
      const updated = await client.query(
        `UPDATE public.attachment_objects SET storage_version=$1
        WHERE id=$2 AND tenant_id=$3 AND object_key=$4 AND storage_version=$5 AND sha256=$6`,
        [version, entry.id, entry.tenant_id, entry.object_key, entry.storage_version, entry.sha256],
      )
      if (updated.rowCount !== 1) throw new BackupError('DATA_MISMATCH')
    })
  } finally {
    store.close()
  }
}
