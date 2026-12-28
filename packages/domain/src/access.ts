import type {} from '../../db/src/access-schema.js'
import { sql } from 'kysely'
import type { z } from 'zod'
import type { Tx } from '../../db/src/index.js'
import {
  groupPatch,
  levelPatch,
  newGroup,
  newLevel,
  type AccessSubject,
  type PageQuery,
} from '../../contracts/src/access.js'
import type { Person } from '../../contracts/src/types.js'
import { requireManager, type Context } from './context.js'
import { audit } from './audit.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { emitEvent } from './events.js'
import { paging } from './members.js'
import { levelVisible, requireAdministrator, requireProject } from './permissions.js'

/** Serialize changes to the authorization graph before taking resource locks.
 * A stale writer must not make an earlier revocation appear to be its own. */
export async function lockAccess(tx: Tx, ctx: Context) {
  return holdAccess(tx, ctx, true)
}

/** Pin a reader's authorization revision before taking dependent row locks. */
export async function holdAccess(tx: Tx, ctx: Context, exclusive = false) {
  const query = tx.selectFrom('tenants').select('access_revision').where('id', '=', ctx.tenant_id)
  const current = await (exclusive ? query.forNoKeyUpdate() : query.forShare()).executeTakeFirstOrThrow()
  if (current.access_revision !== ctx.access_revision) throw new Problem('CONFLICT')
}

export async function invalidateAccess(tx: Tx, ctx: Context) {
  const changed = await tx
    .updateTable('tenants')
    .set({ access_revision: sql<string>`access_revision+1` })
    .where('id', '=', ctx.tenant_id)
    .where('access_revision', '=', ctx.access_revision)
    .returning('id')
    .executeTakeFirst()
  if (!changed) throw new Problem('CONFLICT')
}

export async function accessEvent(
  tx: Tx,
  ctx: Context,
  kind: string,
  row: { id: string; version: string },
  changes: Record<string, unknown>,
) {
  await invalidateAccess(tx, ctx)
  const action = kind + (row.version === '1' ? '.created' : '.updated')
  await audit(tx, ctx, { action, target_id: row.id, target_type: kind, changes })
  await emitEvent(tx, {
    tenant_id: ctx.tenant_id,
    actor_id: ctx.user_id,
    aggregate_type: kind,
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: ctx.trace_id,
    payload: changes,
  })
}

export async function validateUsers(tx: Tx, ids: string[], field: string, internal = true) {
  if (!ids.length) return
  const members = tx
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select('u.id')
    .where('m.user_id', 'in', ids)
    .where('m.state', '=', 'ACTIVE')
    .where('u.state', '=', 'ACTIVE')
  const found = await members
    .where('m.role', 'in', internal ? ['member', 'admin', 'owner'] : ['member', 'admin', 'owner', 'guest'])
    .execute()
  if (found.length !== ids.length) invalid(field, 'INVALID_MEMBER')
}

function groupRows(tx: Tx) {
  return tx.selectFrom('groups as g').select([
    'g.id',
    'g.name',
    'g.active',
    sql<number>`g.version::float8`.as('version'),
    sql<string[]>`array(select gm.user_id from public.group_members gm where gm.tenant_id=g.tenant_id
      and gm.group_id=g.id order by gm.user_id)`.as('user_ids'),
  ])
}

export async function getGroup(tx: Tx, ctx: Context, id: string) {
  requireManager(ctx)
  const row = await groupRows(tx).where('g.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  return row
}

export async function listGroups(tx: Tx, ctx: Context, secret: string, query: PageQuery) {
  requireManager(ctx)
  const page = paging(ctx, secret, 'groups', query)
  const pos = page.position<string>()
  let rows = groupRows(tx)
  if (pos) rows = rows.where('g.id', '>', pos)
  return page.finish(
    await rows
      .orderBy('g.id')
      .limit(page.size + 1)
      .execute(),
    (row) => row.id,
  )
}

type Change = { id: string; version: number }
export async function saveGroup(tx: Tx, ctx: Context, data: z.infer<typeof groupPatch>, change?: Change) {
  requireManager(ctx)
  const parsed = (change ? groupPatch : newGroup).safeParse(data)
  if (!parsed.success) invalid('group')
  const { name, user_ids, active } = parsed.data as z.infer<typeof groupPatch>
  await lockAccess(tx, ctx)
  if (change) checkVersion((await getGroup(tx, ctx, change.id)).version, change.version)
  if (user_ids) await validateUsers(tx, user_ids, 'user_ids')
  const row = await (
    change
      ? tx
          .updateTable('groups')
          .set({ name, active, version: sql<string>`version+1`, updated_at: new Date() })
          .where('id', '=', change.id)
          .returning(['id', 'version', 'active'])
      : tx
          .insertInto('groups')
          .values({ tenant_id: ctx.tenant_id, name: name! })
          .returning(['id', 'version', 'active'])
  ).executeTakeFirstOrThrow()
  if (user_ids) {
    if (change) await tx.deleteFrom('group_members').where('group_id', '=', row.id).execute()
    if (user_ids.length)
      await tx
        .insertInto('group_members')
        .values(user_ids.map((user_id) => ({ tenant_id: ctx.tenant_id, group_id: row.id, user_id })))
        .execute()
  }
  if (change) await requireAdministrator(tx, { groupId: row.id })
  await accessEvent(tx, ctx, 'group', row, { active: row.active, member_count: user_ids?.length })
  return getGroup(tx, ctx, row.id)
}

export async function accessOptions(
  tx: Tx,
  ctx: Context,
  secret: string,
  query: PageQuery,
  projectId: string,
  kind: 'groups' | 'levels',
) {
  await requireProject(tx, ctx, projectId, kind === 'groups' ? 'project.configure' : 'issue.set_security')
  const page = paging(ctx, secret, kind + ':' + projectId, query)
  const pos = page.position<string>()
  const rows =
    kind === 'groups'
      ? tx.selectFrom('groups').select(['id', 'name']).where('active', '=', true)
      : tx
          .selectFrom('security_levels as l')
          .select(['l.id', 'l.name'])
          .where('l.project_id', '=', projectId)
          .where(levelVisible(sql`l.id`, sql`${ctx.user_id}::uuid`))
  const options = tx.selectFrom(rows.as('options')).selectAll()
  const result: Person[] = await (pos ? options.where('id', '>', pos) : options)
    .orderBy('id')
    .limit(page.size + 1)
    .execute()
  return page.finish(result, (row) => row.id)
}

export async function validateSubjects(tx: Tx, subjects: AccessSubject[], field: string, internal = false) {
  const users: string[] = [],
    groups: string[] = []
  const roles = new Set<string>()
  for (const subject of subjects) {
    if ('user_id' in subject) users.push(subject.user_id)
    else if ('group_id' in subject) groups.push(subject.group_id)
    else if (roles.has(subject.role) || subject.role === 'agent') invalid(field, 'INVALID_ROLE')
    else roles.add(subject.role)
  }
  await validateUsers(tx, users, field, internal)
  if (groups.length) {
    const found = await tx
      .selectFrom('groups')
      .select('id')
      .where('active', '=', true)
      .where('id', 'in', groups)
      .execute()
    if (found.length !== groups.length) invalid(field, 'INVALID_GROUP')
  }
}

function levelRows(tx: Tx) {
  return tx.selectFrom('security_levels as l').select([
    'l.id',
    'l.name',
    'l.project_id',
    'l.active',
    sql<number>`l.version::float8`.as('version'),
    sql<AccessSubject[]>`array(select jsonb_strip_nulls(jsonb_build_object(
        'user_id',lm.user_id,'group_id',lm.group_id,'role',lm.role))
        from public.security_level_members lm where lm.tenant_id=l.tenant_id and lm.level_id=l.id
        order by lm.role,lm.group_id,lm.user_id)`.as('members'),
  ])
}

export async function listLevels(tx: Tx, ctx: Context, secret: string, query: PageQuery, projectId: string) {
  await requireProject(tx, ctx, projectId, 'project.configure')
  const page = paging(ctx, secret, 'levels.admin:' + projectId, query)
  const pos = page.position<string>()
  let rows = levelRows(tx).where('l.project_id', '=', projectId)
  if (pos) rows = rows.where('l.id', '>', pos)
  return page.finish(
    await rows
      .orderBy('l.id')
      .limit(page.size + 1)
      .execute(),
    (row) => row.id,
  )
}

export async function getLevel(tx: Tx, ctx: Context, id: string) {
  const row = await levelRows(tx).where('l.id', '=', id).executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  await requireProject(tx, ctx, row.project_id, 'project.configure')
  return row
}

export async function saveLevel(
  tx: Tx,
  ctx: Context,
  target: string | Change,
  data: z.infer<typeof levelPatch>,
) {
  const change = typeof target !== 'string'
  const parsed = (change ? levelPatch : newLevel).safeParse(data)
  if (!parsed.success) invalid('level')
  const { name, members, active } = parsed.data as z.infer<typeof levelPatch>
  await lockAccess(tx, ctx)
  const before = change ? await getLevel(tx, ctx, target.id) : null
  const project_id = change ? before!.project_id : target
  if (change) checkVersion(before!.version, target.version)
  else await requireProject(tx, ctx, project_id, 'project.configure')
  if (change && active === false) {
    const inUse = await tx
      .selectFrom('issues')
      .select('id')
      .where('project_id', '=', project_id)
      .where('security_level_id', '=', target.id)
      .executeTakeFirst()
    const defaultLevel = await tx
      .selectFrom('projects')
      .select('id')
      .where('default_security_level_id', '=', target.id)
      .executeTakeFirst()
    if (inUse || defaultLevel) throw new Problem('CONFLICT')
  }
  if (members) await validateSubjects(tx, members, 'members')
  const row = await (
    change
      ? tx
          .updateTable('security_levels')
          .set({ name, active, version: sql<string>`version+1`, updated_at: new Date() })
          .where('id', '=', target.id)
          .returning(['id', 'version', 'active'])
      : tx
          .insertInto('security_levels')
          .values({ tenant_id: ctx.tenant_id, project_id, name: name! })
          .returning(['id', 'version', 'active'])
  ).executeTakeFirstOrThrow()
  if (members) {
    if (change) await tx.deleteFrom('security_level_members').where('level_id', '=', row.id).execute()
    await tx
      .insertInto('security_level_members')
      .values(
        members.map((subject) => ({
          tenant_id: ctx.tenant_id,
          level_id: row.id,
          role: null,
          user_id: null,
          group_id: null,
          ...subject,
        })),
      )
      .execute()
  }
  await accessEvent(tx, ctx, 'security', row, {
    project_id,
    active: row.active,
    subject_count: members?.length,
  })
  return getLevel(tx, ctx, row.id)
}
