import { createHash } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {
  FeedbackImport,
  FeedbackRevision,
  FeedbackAudience,
  RegisterSource,
} from '../../contracts/src/feedback.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { lockAccess, accessEvent } from './access.js'
import { canonicalJson } from './pagination.js'
import { requireDiscovery, checkDiscoveryMembers } from './discovery-access.js'
import { getSource, requireFeedback } from './feedback-read.js'
import { checkVersion, invalid, Problem } from './errors.js'

// Do not store quotes, customer identities or reader lists in the journal or audit log.
export async function feedbackEvent(
  tx: Tx,
  actor: Context,
  kind: 'feedback_source' | 'feedback_item' | 'feedback_signal',
  row: { id: string; version: string },
) {
  const action = kind + '.created'
  const changes = { version: Number(row.version) }
  await audit(tx, actor, { action, target_type: kind, target_id: row.id, changes })
  await emitEvent(tx, {
    tenant_id: actor.tenant_id,
    actor_id: actor.user_id,
    aggregate_type: kind,
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: actor.trace_id,
    payload: changes,
  })
}

export async function registerFeedbackSource(
  tx: Tx,
  actor: Context,
  project_id: string,
  input: RegisterSource,
) {
  await requireDiscovery(tx, actor, project_id, 'edit')
  await checkDiscoveryMembers(tx, project_id, [input.owner_id], 'owner_id')
  const row = await tx
    .insertInto('feedback_sources')
    .values({ ...input, project_id, tenant_id: actor.tenant_id })
    .onConflict((c) => c.doNothing())
    .returning(['id', 'version'])
    .executeTakeFirst()
  if (!row) throw new Problem('CONFLICT')
  await feedbackEvent(tx, actor, 'feedback_source', row)
  return getSource(tx, actor, row.id)
}
function audience(owner: string, readers: string[]) {
  const values = readers.map((v) => v.toLowerCase()).sort()
  if (values.includes(owner)) invalid('readers', 'OWNER_ALREADY_INCLUDED')
  return values
}
async function setReaders(tx: Tx, tenant_id: string, item_id: string, readers: string[]) {
  await tx.deleteFrom('feedback_readers').where('item_id', '=', item_id).execute()
  if (readers.length)
    await tx
      .insertInto('feedback_readers')
      .values(readers.map((user_id) => ({ tenant_id, item_id, user_id })))
      .execute()
}
async function insertRevision(
  tx: Tx,
  tenant_id: string,
  project_id: string,
  item_id: string,
  revision: number,
  input: FeedbackRevision,
) {
  const { customer_id, author, organization_id, organization, occurred_at, body } = input
  await tx
    .insertInto('feedback_revisions')
    .values({
      tenant_id,
      project_id,
      item_id,
      revision,
      customer_id,
      author,
      organization_id,
      organization,
      occurred_at: new Date(occurred_at),
      body,
    })
    .execute()
}

export async function importFeedback(tx: Tx, actor: Context, project_id: string, input: FeedbackImport) {
  const tenant_id = actor.tenant_id
  const source = await getSource(tx, actor, input.source_id, project_id)
  if (!source.owner) invalid('source_id', 'USER_UNAVAILABLE')
  const readers = audience(source.owner.id, input.readers)
  await checkDiscoveryMembers(tx, project_id, readers, 'readers')
  const identity = { tenant_id, project_id, source_id: source.id, external_key: input.external_key }
  const fingerprint = createHash('sha256')
    .update(canonicalJson({ ...input, source_id: source.id, readers }))
    .digest('hex')
  const row = await tx
    .insertInto('feedback_items')
    .values({ ...identity, submitted_by: actor.user_id, import_fingerprint: fingerprint })
    .onConflict((c) => c.columns(['tenant_id', 'project_id', 'source_id', 'external_key']).doNothing())
    .returning(['id', 'version'])
    .executeTakeFirst()
  if (!row) {
    const prior = await tx
      .selectFrom('feedback_items')
      .where('project_id', '=', project_id)
      .where('source_id', '=', source.id)
      .where('external_key', '=', input.external_key)
      .select(['id', 'submitted_by', 'import_fingerprint'])
      .executeTakeFirstOrThrow()
    if (prior.submitted_by !== actor.user_id || prior.import_fingerprint !== fingerprint)
      throw new Problem('CONFLICT')
    // A repeated import returns the original receipt, never the current revision or ACL.
    return { id: prior.id, version: 1 }
  }
  await insertRevision(tx, tenant_id, project_id, row.id, 1, input)
  await setReaders(tx, tenant_id, row.id, readers)
  await feedbackEvent(tx, actor, 'feedback_item', row)
  return { id: row.id, version: Number(row.version) }
}

export async function editFeedback(
  tx: Tx,
  actor: Context,
  id: string,
  input: FeedbackRevision | FeedbackAudience,
  expected?: number,
) {
  await lockAccess(tx, actor)
  const row = await requireFeedback(tx, actor, id, true, true)
  checkVersion(row.version, expected)
  const readers = audience(row.owner_id, input.readers)
  await checkDiscoveryMembers(tx, row.project_id, readers, 'readers')
  const confirmed = 'confirmed' in input && input.confirmed
  if (confirmed && !readers.length) invalid('readers', 'REQUIRED')
  const revision = 'body' in input ? row.revision + 1 : row.revision
  if ('body' in input) await insertRevision(tx, actor.tenant_id, row.project_id, id, revision, input)
  const updated = await tx
    .updateTable('feedback_items')
    .where('id', '=', id)
    .set({
      version: sql`version+1`,
      updated_at: new Date(),
      revision,
      approved_at: confirmed ? new Date() : null,
    })
    .returning(['id', 'version'])
    .executeTakeFirstOrThrow()
  await setReaders(tx, actor.tenant_id, id, readers)
  await accessEvent(tx, actor, 'feedback_item', updated, {
    version: Number(updated.version),
    revision,
    confirmed,
  })
  return { id: updated.id, version: Number(updated.version) }
}
