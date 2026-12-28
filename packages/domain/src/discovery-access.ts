import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/discovery-schema.js'
import type { DiscoveryCapabilities, DiscoverySearch } from '../../contracts/src/discovery.js'
import type { Context } from './context.js'
import { Problem, invalid } from './errors.js'
import { requireFeature } from './features.js'
import { paging } from './members.js'
import { projectVisible, requireProject } from './permissions.js'
import { internalMember } from './teams.js'

export type DiscoveryAction = 'read' | 'manage' | 'create' | 'edit' | 'contribute'

export async function installDiscovery(tx: Tx, actor: Context, project_id: string) {
  const scope = { tenant_id: actor.tenant_id, project_id }
  await tx.insertInto('discovery_settings').values(scope).execute()
  await tx
    .insertInto('idea_types')
    .values(['Гипотеза', 'Проблема', 'Решение'].map((name) => ({ ...scope, name })))
    .execute()
  await tx
    .insertInto('discovery_grants')
    .values({
      ...scope,
      user_id: actor.user_id,
      role: 'CREATOR',
      allow_create: false,
    })
    .execute()
}

export function discoveryMember(project: RawBuilder<unknown>, user: RawBuilder<unknown>) {
  return sql<boolean>`exists (
    select 1 from public.project_access dc
    join public.users human on human.id=dc.user_id
    where dc.project_id=${project}::uuid and dc.user_id=${user}::uuid and dc.role<>'guest'
      and not (human.rule_service or human.form_service)
  )`
}

export async function checkDiscoveryMembers(tx: Tx, project: string, ids: string[], field: string) {
  if (!ids.length) return
  const users = await tx
    .selectFrom('users as u')
    .where(discoveryMember(sql`${project}`, sql`u.id`))
    .where('u.id', 'in', ids)
    .select('u.id')
    .execute()
  if (users.length !== ids.length) invalid(field, 'USER_UNAVAILABLE')
}

export async function requireDiscovery(
  tx: Tx,
  actor: Context,
  project: string,
  action: DiscoveryAction = 'read',
  lock = false,
) {
  internalMember(actor)
  await requireFeature(tx, actor, 'DISCOVERY')
  const grant = await requireProject(tx, actor, project)
  if (grant.archived_at || grant.role === 'guest') throw new Problem('NOT_FOUND')
  // Mutations lock this project before an idea so opposite edges cannot form a cycle.
  let query = tx
    .selectFrom('discovery_settings as s')
    .innerJoin('projects as p', 'p.id', 's.project_id')
    .leftJoin('discovery_grants as g', (join) =>
      join.onRef('g.project_id', '=', 's.project_id').on('g.user_id', '=', actor.user_id),
    )
    .where('p.kind', '=', 'DISCOVERY')
    .where('p.id', '=', project)
    .select(['s.id', 's.version', 's.fields', 'g.role', 'g.allow_create'])
  if (lock) query = query.forUpdate('s')
  const row = await query.executeTakeFirst()
  if (!row) throw new Problem('NOT_FOUND')
  const permits = (operation: 'idea.edit' | 'idea.create' | 'idea.contribute', assigned: boolean) =>
    !grant.denies.includes(operation) && (assigned || grant.permissions.includes(operation))
  const creator = row.role === 'CREATOR'
  const caps: DiscoveryCapabilities = {
    can_manage: grant.role === 'project_admin' && grant.permissions.includes('project.configure'),
    can_create: permits('idea.create', creator || row.allow_create === true),
    can_edit: permits('idea.edit', creator),
    can_contribute: permits('idea.contribute', row.role !== null),
  }
  if (action !== 'read' && !caps[`can_${action}`]) throw new Problem('FORBIDDEN')
  return { id: row.id, project_id: project, version: row.version, fields: row.fields, caps }
}

export async function listDiscoveryProjects(tx: Tx, actor: Context, secret: string, params: DiscoverySearch) {
  internalMember(actor)
  await requireFeature(tx, actor, 'DISCOVERY')
  const page = paging(actor, secret, 'discovery.projects', params)
  const cursor = page.position<{ name: string; id: string }>()
  let query = tx
    .selectFrom('projects as p')
    .where('p.kind', '=', 'DISCOVERY')
    .where(projectVisible(actor, 'p', true))
    .select(['p.id', 'p.key', 'p.name'])
  if (params.q)
    query = query.where(
      sql<boolean>`strpos(lower((p.key || ' ' || p.name) collate pg_catalog."pg_c_utf8"),${params.q.toLowerCase()})>0`,
    )
  if (cursor) query = query.where(sql<boolean>`(p.name,p.id)>(${cursor.name},${cursor.id}::uuid)`)
  return page.finish(
    await query
      .orderBy('p.name')
      .orderBy('p.id')
      .limit(page.size + 1)
      .execute(),
    ({ name, id }) => ({ name, id }),
  )
}

export async function listDiscoveryMembers(
  tx: Tx,
  actor: Context,
  secret: string,
  project: string,
  params: DiscoverySearch,
) {
  await requireDiscovery(tx, actor, project)
  const page = paging(actor, secret, 'discovery.members', { ...params, project })
  const cursor = page.position<{ name: string; id: string }>()
  let query = tx
    .selectFrom('users as u')
    .select(['u.id', 'u.name'])
    .where(discoveryMember(sql`${project}`, sql`u.id`))
  if (params.q)
    query = query.where(
      sql<boolean>`strpos(lower(u.name collate pg_catalog."pg_c_utf8"),${params.q.toLowerCase()})>0`,
    )
  if (cursor) query = query.where(sql<boolean>`(u.name,u.id)>(${cursor.name},${cursor.id}::uuid)`)
  return page.finish(
    await query
      .orderBy('u.name')
      .orderBy('u.id')
      .limit(page.size + 1)
      .execute(),
    (row) => row,
  )
}
