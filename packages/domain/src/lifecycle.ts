import { managedOpsType } from './ops-scheme.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { LifecycleAction, LifecycleQuery, LifecycleResult } from '../../contracts/src/lifecycle.js'
import type { Tx } from '../../db/src/index.js'
import { lockAccess, invalidateAccess } from './access.js'
import { audit } from './audit.js'
import type { Context } from './context.js'
import { checkVersion, Problem } from './errors.js'
import { lockProject, recordIssueChange, validateParent } from './issues.js'
import { paging } from './members.js'
import { issueVisible, requireProject } from './permissions.js'
import { lockSprints } from './sprint-lock.js'
import { changeScope } from './sprint-members.js'
import { timestamp } from './sprint-write.js'

const expiry = sql<Date | null>`i.deleted_at + interval '720 hours'`
const archived = sql<boolean>`i.archived_at IS NOT NULL`
const atRoot = (trash: boolean) => sql<boolean>`not exists (
 select from public.lifecycle_events e where e.tenant_id=i.tenant_id and e.issue_id=i.id
 and e.operation_id=${trash ? sql`i.trash_operation_id` : sql`i.archive_operation_id`}
 and e.root_id<>i.id)`

export async function listLifecycle(
  tx: Tx,
  ctx: Context,
  secret: string,
  project: string,
  query: LifecycleQuery,
) {
  const trash = query.state === 'TRASH'
  await requireProject(tx, ctx, project, trash ? 'issue.delete' : 'issue.archive')
  const page = paging(ctx, secret, 'lifecycle/' + project, query)
  const last = page.position<{ at: string; id: string }>()
  const changed = trash ? 'i.deleted_at' : 'i.archived_at'
  let rows = tx
    .selectFrom('issues as i')
    .where('i.project_id', '=', project)
    .where(issueVisible(ctx, 'i', trash ? 'trash' : false))
    .where(trash ? sql<boolean>`${expiry} > statement_timestamp()` : archived)
    .select([
      'i.id',
      'i.key',
      'i.summary',
      'i.version',
      atRoot(trash).as('is_root'),
      sql<Date>`${sql.ref(changed)}`.as('at'),
      expiry.as('expires_at'),
    ])
  if (last)
    rows = rows.where(sql<boolean>`(${sql.ref(changed)},i.id)<(${last.at}::timestamptz,${last.id}::uuid)`)
  const data = await rows
    .orderBy(changed, 'desc')
    .orderBy('i.id', 'desc')
    .limit(page.size + 1)
    .execute()
  return page.finish(
    data.map(({ at, version, expires_at, ...item }) => ({
      ...item,
      version: Number(version),
      changed_at: at.toISOString(),
      expires_at: expires_at?.toISOString() ?? null,
    })),
    (row) => ({ at: row.changed_at, id: row.id }),
  )
}

const compatible = sql<boolean>`exists (
 select from public.scheme_bindings b join public.workflow_versions w on w.tenant_id=b.tenant_id and w.id=b.workflow_version_id
 join public.statuses st on st.tenant_id=b.tenant_id and st.id=i.status_id and st.active
 where b.tenant_id=i.tenant_id and b.project_id=i.project_id and b.type_id=i.type_id and b.active
 and t.active and w.id=i.workflow_version_id and w.state='PUBLISHED'
 and exists (select from public.project_statuses ps where ps.tenant_id=i.tenant_id and ps.project_id=i.project_id and ps.status_id=i.status_id)
)`

function groupQuery(tx: Tx, ctx: Context, restore: boolean) {
  return tx
    .selectFrom('issues as i')
    .innerJoin('issue_types as t', 't.id', 'i.type_id')
    .select([
      'i.id',
      'i.key',
      'i.version',
      'i.project_id',
      'i.archived_at',
      'i.deleted_at',
      'i.parent_id',
      't.level',
      't.parent_levels',
      'i.archive_operation_id',
      'i.trash_operation_id',
      atRoot(restore).as('is_root'),
      compatible.as('compatible'),
      issueVisible(ctx, 'i', restore ? 'trash' : false).as('visible'),
      sql<boolean>`${expiry} <= clock_timestamp()`.as('expired'),
    ])
}

type Member = Awaited<ReturnType<ReturnType<typeof groupQuery>['executeTakeFirstOrThrow']>>
const state = (row: { archived_at: Date | null; deleted_at: Date | null }): LifecycleResult['state'] =>
  row.deleted_at ? 'TRASH' : row.archived_at ? 'ARCHIVED' : 'ACTIVE'

async function checkScope(tx: Tx, ctx: Context, root: Member, remove: boolean, apply: boolean) {
  const owner = root.level === -1 ? root.parent_id! : root.id
  const current = await tx
    .selectFrom('sprint_memberships as m')
    .innerJoin('sprints as s', 's.id', 'm.sprint_id')
    .where('m.issue_id', '=', owner)
    .where('m.left_at', 'is', null)
    .select(['s.id', 's.state'])
    .executeTakeFirst()
  if (!current) return
  if (current.state === 'ACTIVE')
    throw new Problem('CONFLICT', [{ field: 'sprint_id', code: 'REMOVE_FROM_ACTIVE_SPRINT' }])
  if (remove && owner === root.id) {
    const { sprint } = await lockSprints(tx, ctx, current.id, undefined, [owner])
    if (apply) await changeScope(tx, ctx, sprint, [], [owner], await timestamp(tx))
  }
}

// Changes to hierarchy, current ACL, workflow and sprint scope are serialized
// before discovering the group. A hidden dependent never disappears silently.
export async function lifecycleGroup(
  tx: Tx,
  ctx: Context,
  id: string,
  action: LifecycleAction,
  version?: number,
  apply = false,
) {
  const restore = action === 'restore'
  const recovering = restore || action === 'unarchive'
  const permission = restore || action === 'delete' ? 'issue.delete' : 'issue.archive'
  await lockAccess(tx, ctx)
  const initial = await tx
    .selectFrom('issues as i')
    .where('i.id', '=', id)
    .where(issueVisible(ctx, 'i', restore ? 'trash' : false))
    .select(['i.project_id', 'i.type_id'])
    .executeTakeFirst()
  if (!initial) throw new Problem('NOT_FOUND')
  await lockProject(tx, ctx, initial.project_id, true)
  await requireProject(tx, ctx, initial.project_id, permission)
  if (await managedOpsType(tx, initial.type_id)) throw new Problem('CONFLICT')
  const query = groupQuery(tx, ctx, restore).where('i.project_id', '=', initial.project_id)
  const root = await query.where('i.id', '=', id).forUpdate('i').executeTakeFirst()
  if (!root?.visible) throw new Problem('NOT_FOUND')
  checkVersion(root.version, version)
  if (
    !root.is_root ||
    root.expired ||
    (action === 'archive' && root.archived_at) ||
    (action === 'unarchive' && !root.archived_at)
  )
    throw new Problem('CONFLICT')
  let children = query.where('i.parent_id', '=', id).where('t.level', '=', -1)
  if (restore) children = children.where('i.trash_operation_id', '=', root.trash_operation_id!)
  else {
    children = children.where('i.deleted_at', 'is', null)
    if (action === 'unarchive')
      children = children.where('i.archive_operation_id', '=', root.archive_operation_id!)
    if (action === 'archive') children = children.where('i.archived_at', 'is', null)
  }
  const group = [root, ...(root.level === 0 ? await children.orderBy('i.id').forUpdate('i').execute() : [])]
  if (group.some((row) => !row.visible)) throw new Problem('FORBIDDEN')
  if (recovering) {
    if (group.some((row) => !row.compatible || row.expired)) throw new Problem('CONFLICT')
    await validateParent(tx, ctx, root.project_id, root, root.parent_id, id)
  }
  await checkScope(tx, ctx, root, !recovering, apply)
  return group
}

export async function changeLifecycle(
  tx: Tx,
  ctx: Context,
  id: string,
  action: LifecycleAction,
  version?: number,
  expected?: Map<string, number>,
): Promise<LifecycleResult> {
  const group = await lifecycleGroup(tx, ctx, id, action, version, true)
  if (
    expected &&
    (group.length !== expected.size || group.some((row) => expected.get(row.id) !== Number(row.version)))
  )
    throw new Problem('STALE_VERSION')
  const operation_id = randomUUID()
  const at = await timestamp(tx)
  const fields = {
    archive: { archived_at: at, archive_operation_id: operation_id },
    unarchive: { archived_at: null, archive_operation_id: null },
    delete: { deleted_at: at, trash_operation_id: operation_id },
    restore: { deleted_at: null, trash_operation_id: null },
  }[action]
  let update = tx
    .updateTable('issues')
    .set({ ...fields, updated_at: at, version: sql<string>`version+1` })
    .where(
      'id',
      'in',
      group.map((row) => row.id),
    )
  if (action === 'restore')
    update = update.where(
      sql<boolean>`deleted_at > clock_timestamp() - interval '720 hours' and purged_at is null`,
    )
  const changed = await update.returning(['id', 'key', 'version', 'archived_at', 'deleted_at']).execute()
  if (changed.length !== group.length) throw new Problem('CONFLICT')
  const previous = new Map(group.map((row) => [row.id, state(row)]))
  const kind = {
    archive: 'issue.archived',
    unarchive: 'issue.unarchived',
    delete: 'issue.deleted',
    restore: 'issue.restored',
  }[action]
  for (const row of changed) {
    const before = previous.get(row.id)!
    await sql`insert into public.lifecycle_events(tenant_id,issue_id,operation_id,root_id,previous_state,action,actor_id,occurred_at)
   values (${ctx.tenant_id},${row.id},${operation_id},${id},${before},${action},${ctx.user_id},${at})`.execute(
      tx,
    )
    await recordIssueChange(
      tx,
      ctx,
      row,
      kind,
      { state: before },
      { state: state(row) },
      { operation_id },
      at,
    )
  }
  const root = changed.find((row) => row.id === id)!
  const changes = { operation_id, changed_count: changed.length, state: state(root) }
  await audit(tx, ctx, { action: kind, target_id: id, target_type: 'issue', changes })
  await invalidateAccess(tx, ctx)
  return {
    ...changes,
    id,
    key: root.key,
    version: Number(root.version),
    expires_at: root.deleted_at ? new Date(root.deleted_at.getTime() + 720 * 3600000).toISOString() : null,
  }
}
