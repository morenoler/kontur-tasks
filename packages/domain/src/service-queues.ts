import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { QueueRow } from '../../db/src/service-sla-schema.js'
import type {
  QueueInput,
  QueueQuery,
  QueueList,
  QueueRequestQuery,
  ServiceQueue,
} from '../../contracts/src/service-queues.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'
import { requireProject } from './permissions.js'
import { prepareSearch } from './search.js'
import { requireServiceAdmin, requireServiceAgent } from './service-access.js'
import { queueCount, queuePage, visibleQueueIds } from './service-queue-query.js'

async function fetchQueue(tx: Tx, id: string, allowDeleted = false) {
  const queue = await tx.selectFrom('service_queues').selectAll().where('id', '=', id).executeTakeFirst()
  if (!queue || (queue.deleted_at && !allowDeleted)) throw new Problem('NOT_FOUND')
  return queue
}

export async function queueAdmin(tx: Tx, actor: Context, id: string, allowDeleted = false) {
  const row = await fetchQueue(tx, id, allowDeleted)
  await requireServiceAdmin(tx, actor, row.project_id)
  return row
}

async function agentQueue(tx: Tx, actor: Context, id: string) {
  const row = await fetchQueue(tx, id)
  await requireServiceAgent(tx, actor, row.project_id)
  return row
}

export async function queryQueueSelection(tx: Tx, actor: Context, id: string, now = new Date()) {
  const row = await agentQueue(tx, actor, id)
  return visibleQueueIds(tx, actor, row, now)
}

export async function listQueueRequests(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: QueueRequestQuery,
  now = new Date(),
) {
  const row = await agentQueue(tx, actor, id)
  return queuePage(tx, actor, secret, row, query, now)
}

async function dto(tx: Tx, actor: Context, row: QueueRow, now: Date): Promise<ServiceQueue> {
  const { id, version, project_id, parent_id, position, name, jql, columns, sla, is_default } = row
  const count = await queueCount(tx, actor, row, now)
  return {
    id,
    version: Number(version),
    project_id,
    parent_id,
    position,
    name,
    jql,
    columns,
    sla,
    is_default,
    count,
  }
}

export async function listQueues(
  tx: Tx,
  actor: Context,
  secret: string,
  query: QueueQuery,
  now = new Date(),
): Promise<QueueList> {
  const { project_id } = query
  await requireServiceAgent(tx, actor, project_id)
  const { permissions, role } = await requireProject(tx, actor, project_id)
  const page = paging(actor, secret, 'service.queues', query)
  const cursor = page.position<{ position: number; id: string }>()
  let rows = tx
    .selectFrom('service_queues')
    .selectAll()
    .where('project_id', '=', project_id)
    .where('deleted_at', 'is', null)
  if (cursor) rows = rows.where(sql<boolean>`(position,id)>(${cursor.position},${cursor.id}::uuid)`)
  const entries = await rows
    .orderBy('position')
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  const result = page.finish(entries, ({ id, position }) => ({ id, position }))
  const data: ServiceQueue[] = []
  for (const entry of result.data) {
    try {
      data.push(await dto(tx, actor, entry, now))
    } catch (error) {
      // У фильтра мог исчезнуть доступный текущему агенту справочник. Сама
      // очередь не должна раскрывать его параметры и ломать список остальных.
      if (!(error instanceof Problem && ['VALIDATION_ERROR', 'NOT_FOUND', 'FORBIDDEN'].includes(error.code)))
        throw error
      const { id, version, parent_id, position, name, columns, sla, is_default } = entry
      data.push({
        id,
        version: Number(version),
        project_id,
        parent_id,
        position,
        name,
        columns,
        sla,
        is_default,
        jql: '',
        count: 0,
      })
    }
  }
  return {
    ...result,
    data,
    can_manage: role === 'project_admin' && permissions.includes('project.configure'),
  }
}

async function lockTree(tx: Tx, projectId: string) {
  await sql`select pg_advisory_xact_lock(hashtextextended('service-queue:' || ${projectId}::text,0))`.execute(
    tx,
  )
}

async function validateQueue(tx: Tx, actor: Context, input: QueueInput, original?: QueueRow) {
  if (original?.is_default && (input.jql || input.sla || input.parent_id)) invalid('queue', 'DEFAULT_QUEUE')
  if (input.jql) await prepareSearch(tx, actor, input.jql)
  const same = await tx
    .selectFrom('service_queues')
    .select('id')
    .where('project_id', '=', input.project_id)
    .where('deleted_at', 'is', null)
    .where(sql<boolean>`lower(name)=lower(${input.name})`)
    .executeTakeFirst()
  if (same && same.id !== original?.id) throw new Problem('CONFLICT')
  if (!input.parent_id) return
  const { rows } = await sql<{ id: string }>`with recursive ancestors(id,parent_id) as (
     select id,parent_id from public.service_queues where project_id=${input.project_id}::uuid and id=${input.parent_id}::uuid and deleted_at is null
     union select q.id,q.parent_id from public.service_queues q join ancestors a on a.parent_id=q.id
   ) select id from ancestors`.execute(tx)
  if (!rows.length) invalid('parent_id', 'UNKNOWN_PARENT')
  if (rows.some((item) => item.id === original?.id)) invalid('parent_id', 'CYCLE')
}

async function announce(tx: Tx, actor: Context, row: QueueRow, action: string) {
  const event_type = 'service.queue_' + action
  await audit(tx, actor, {
    target_type: 'service_queue',
    target_id: row.id,
    action: event_type,
    changes: { project_id: row.project_id, version: Number(row.version) },
  })
  await emitEvent(tx, {
    tenant_id: actor.tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'service_queue',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type,
    correlation_id: actor.trace_id,
    payload: { project_id: row.project_id },
  })
}

export async function saveQueue(tx: Tx, actor: Context, input: QueueInput, id?: string, version?: number) {
  await requireServiceAdmin(tx, actor, input.project_id)
  await lockTree(tx, input.project_id)
  const original = id ? await fetchQueue(tx, id) : undefined
  if (original) {
    if (original.project_id !== input.project_id) throw new Problem('NOT_FOUND')
    checkVersion(original.version, version)
  }
  await validateQueue(tx, actor, input, original)
  const row = original
    ? await tx
        .updateTable('service_queues')
        .set({ ...input, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
        .where('id', '=', original.id)
        .returningAll()
        .executeTakeFirstOrThrow()
    : await tx
        .insertInto('service_queues')
        .values({ ...input, tenant_id: actor.tenant_id })
        .returningAll()
        .executeTakeFirstOrThrow()
  await announce(tx, actor, row, original ? 'updated' : 'created')
  return dto(tx, actor, row, new Date())
}

export async function deleteQueue(tx: Tx, actor: Context, id: string, version?: number) {
  const { project_id } = await queueAdmin(tx, actor, id)
  await lockTree(tx, project_id)
  const row = await fetchQueue(tx, id)
  checkVersion(row.version, version)
  const child = await tx
    .selectFrom('service_queues')
    .select('id')
    .where('parent_id', '=', id)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  if (row.is_default || child) throw new Problem('CONFLICT')
  const updated = await tx
    .updateTable('service_queues')
    .set({
      deleted_at: sql<Date>`clock_timestamp()`,
      updated_at: sql<Date>`clock_timestamp()`,
      version: sql<string>`version+1`,
    })
    .where('id', '=', id)
    .returningAll()
    .executeTakeFirstOrThrow()
  await announce(tx, actor, updated, 'deleted')
}
