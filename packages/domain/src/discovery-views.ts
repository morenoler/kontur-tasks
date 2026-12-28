import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { DiscoveryViewInput, DiscoveryView } from '../../contracts/src/discovery.js'
import type { Context } from './context.js'
import { requireDiscovery } from './discovery-access.js'
import { audit } from './audit.js'
import { checkVersion, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'

const columns = ['id', 'project_id', 'version', 'name', 'layout', 'ordering', 'stage'] as const

export async function discoveryViews(
  tx: Tx,
  actor: Context,
  secret: string,
  project: string,
  input: { limit?: number; cursor?: string },
) {
  await requireDiscovery(tx, actor, project)
  const page = paging(actor, secret, 'discovery.views', { ...input, project })
  const cursor = page.position<string>()
  let query = tx
    .selectFrom('idea_views')
    .select(columns)
    .where('project_id', '=', project)
    .where('removed_at', 'is', null)
  if (cursor) query = query.where('id', '>', cursor)
  const rows = await query
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    rows.map((row) => ({ ...row, version: Number(row.version) })),
    (row) => row.id,
  )
}

export async function authorizeView(tx: Tx, actor: Context, id: string) {
  const item = await tx.selectFrom('idea_views').select('project_id').where('id', '=', id).executeTakeFirst()
  if (!item) throw new Problem('NOT_FOUND')
  await requireDiscovery(tx, actor, item.project_id, 'edit')
  return item.project_id
}

export async function saveView(
  tx: Tx,
  actor: Context,
  project_id: string,
  input: DiscoveryViewInput | null,
  id?: string,
  expected?: number,
): Promise<DiscoveryView> {
  const { tenant_id } = actor
  await requireDiscovery(tx, actor, project_id, 'edit', true)
  let row
  if (id) {
    const existing = await tx
      .selectFrom('idea_views')
      .select('version')
      .where('id', '=', id)
      .where('project_id', '=', project_id)
      .where('removed_at', 'is', null)
      .forUpdate()
      .executeTakeFirst()
    if (!existing) throw new Problem('NOT_FOUND')
    checkVersion(existing.version, expected)
    row = await tx
      .updateTable('idea_views')
      .where('id', '=', id)
      .set({ ...(input ?? { removed_at: new Date() }), version: sql`version+1`, updated_at: new Date() })
      .returning(columns)
      .executeTakeFirstOrThrow()
  } else {
    if (!input) throw new Problem('BAD_REQUEST')
    row = await tx
      .insertInto('idea_views')
      .values({ ...input, tenant_id, project_id })
      .returning(columns)
      .executeTakeFirstOrThrow()
  }
  const action = !id ? 'idea_view.created' : input ? 'idea_view.updated' : 'idea_view.deleted'
  await audit(tx, actor, {
    target_type: 'idea_view',
    target_id: row.id,
    action,
    changes: { version: Number(row.version) },
  })
  await emitEvent(tx, {
    tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'idea_view',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: actor.trace_id,
  })
  return { ...row, version: Number(row.version) }
}
