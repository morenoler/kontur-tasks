import { installOpsScheme } from './ops-scheme.js'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { OpsServiceRow } from '../../db/src/ops-services-schema.js'
import type {
  OpsService,
  OpsServiceInput,
  OpsServiceList,
  OpsServiceQuery,
  OpsImpact,
  OpsResponderQuery,
} from '../../contracts/src/ops-services.js'
import type { Person } from '../../contracts/src/types.js'
import type { Context } from './context.js'
import { audit } from './audit.js'
import { emitEvent } from './events.js'
import { checkVersion, invalid, Problem } from './errors.js'
import { hasFeature, requireFeature } from './features.js'
import { paging } from './members.js'
import { projectVisible, requireProject } from './permissions.js'
import { internalMember } from './teams.js'

type OpsAction = 'read' | 'manage' | 'respond'
async function opsProject(tx: Tx, actor: Context, projectId: string, action: OpsAction = 'read') {
  internalMember(actor)
  await requireFeature(tx, actor, 'SERVICE')
  const permission =
    action === 'respond' ? 'incident.respond' : action === 'manage' ? 'project.configure' : 'project.view'
  const access = await requireProject(tx, actor, projectId, permission)
  const project = await tx
    .selectFrom('projects')
    .select('kind')
    .where('id', '=', projectId)
    .executeTakeFirstOrThrow()
  if (access.archived_at || project.kind !== 'SERVICE') throw new Problem('NOT_FOUND')
  if (action === 'manage' && access.role !== 'project_admin') throw new Problem('FORBIDDEN')
  return access
}
export async function requireOpsService(
  tx: Tx,
  actor: Context,
  serviceId: string,
  action: OpsAction = 'read',
): Promise<OpsServiceRow> {
  const item = await tx.selectFrom('services').selectAll().where('id', '=', serviceId).executeTakeFirst()
  if (!item) throw new Problem('NOT_FOUND')
  await opsProject(tx, actor, item.project_id, action)
  return item
}
export const requireOpsAdmin = (tx: Tx, actor: Context, projectId: string) =>
  opsProject(tx, actor, projectId, 'manage')

export function respondersIn(tx: Tx, projectId: string) {
  return tx
    .selectFrom('project_access as pa')
    .innerJoin('users as u', 'u.id', 'pa.user_id')
    .innerJoin('projects as p', 'p.id', 'pa.project_id')
    .where('p.kind', '=', 'SERVICE')
    .where('p.archived_at', 'is', null)
    .where('pa.project_id', '=', projectId)
    .where('pa.role', '!=', 'guest')
    .where(
      sql<boolean>`NOT (u.rule_service OR u.form_service)
      AND 'incident.respond'=any(pa.allows)
      AND NOT (pa.denies && ARRAY['incident.respond','project.view']::text[])`,
    )
    .select(['u.id', 'u.name'])
}
export async function opsResponders(tx: Tx, actor: Context, projectId: string): Promise<Person[]> {
  await opsProject(tx, actor, projectId)
  return respondersIn(tx, projectId).orderBy('u.name').orderBy('u.id').execute()
}
export async function listOpsResponders(tx: Tx, actor: Context, secret: string, query: OpsResponderQuery) {
  await opsProject(tx, actor, query.project_id)
  const page = paging(actor, secret, 'opsService.responders', query)
  const cursor = page.position<Person>()
  let rows = respondersIn(tx, query.project_id)
  if (query.team_id) {
    let available = tx
      .selectFrom('team_members as tm')
      .select('tm.user_id')
      .where('tm.team_id', '=', query.team_id)
    if (!(await hasFeature(tx, actor, 'GOALS')))
      available = available.where(
        'tm.team_id',
        'in',
        tx.selectFrom('services').select('team_id').where('project_id', '=', query.project_id),
      )
    rows = rows.where('u.id', 'in', available)
  }
  if (cursor) rows = rows.where(sql<boolean>`(u.name,u.id)>(${cursor.name},${cursor.id}::uuid)`)
  return page.finish(
    await rows
      .orderBy('u.name')
      .orderBy('u.id')
      .limit(page.size + 1)
      .execute(),
    (person) => person,
  )
}

function visibleServices(tx: Tx, actor: Context) {
  return tx
    .selectFrom('services as svc')
    .innerJoin('projects as p', 'p.id', 'svc.project_id')
    .innerJoin('project_access as pa', 'pa.project_id', 'p.id')
    .where('pa.user_id', '=', actor.user_id)
    .where('p.tenant_id', '=', actor.tenant_id)
    .where('p.kind', '=', 'SERVICE')
    .where('p.archived_at', 'is', null)
}
function data(tx: Tx, actor: Context) {
  return visibleServices(tx, actor)
    .innerJoin('escalation_policies as policy', (j) =>
      j.onRef('policy.service_id', '=', 'svc.id').onRef('policy.version', '=', 'svc.version'),
    )
    .innerJoin('users as o', 'o.id', 'svc.owner_id')
    .innerJoin('teams as team', 'team.id', 'svc.team_id')
    .innerJoin('users as backup', 'backup.id', 'policy.backup_id')
    .select([
      'svc.id',
      'svc.project_id',
      'svc.name',
      'svc.criticality',
      'svc.team_id',
      'svc.owner_id',
      'o.name as owner_name',
      'team.name as team_name',
      'backup.name as backup_name',
      sql<number>`svc.version::float8`.as('version'),
      sql<boolean>`pa.role='project_admin' and not ('project.configure'=any(pa.denies))`.as('can_manage'),
      sql<boolean>`'incident.respond'=any(pa.allows) and not ('incident.respond'=any(pa.denies))`.as(
        'can_respond',
      ),
      sql<
        OpsService['escalation']
      >`jsonb_build_object('backup_id',policy.backup_id,'backup_after_seconds',policy.backup_after_seconds,'owner_after_seconds',policy.owner_after_seconds)`.as(
        'escalation',
      ),
      sql<string[]>`array(select d.dependency_id from public.service_dependencies d
        join public.services target on target.tenant_id=d.tenant_id and target.id=d.dependency_id
        join public.projects related on related.tenant_id=target.tenant_id and related.id=target.project_id
        where d.tenant_id=svc.tenant_id and d.service_id=svc.id and ${projectVisible(actor, 'related', true)}
        order by d.dependency_id)`.as('dependency_ids'),
    ])
}
export async function getOpsService(tx: Tx, actor: Context, id: string): Promise<OpsService> {
  await requireOpsService(tx, actor, id)
  return data(tx, actor).where('svc.id', '=', id).executeTakeFirstOrThrow()
}

type ServiceKey = { name: string; id: string }
const keyOf = ({ id, name }: ServiceKey) => ({ name, id })
async function servicePage(
  tx: Tx,
  actor: Context,
  secret: string,
  query: OpsServiceQuery,
  root?: OpsServiceRow,
) {
  const page = paging(actor, secret, root ? 'opsService.impact' : 'opsService.list', {
    ...query,
    root_id: root?.id,
    version: root?.version,
  })
  const cursor = page.position<ServiceKey>()
  let rows = data(tx, actor)
  if (query.project_id) rows = rows.where('svc.project_id', '=', query.project_id)
  if (root)
    rows = rows.where(sql<boolean>`svc.id in (
    with recursive affected(id) as (
      select ${root.id}::uuid
      union
      select link.service_id from public.service_dependencies link join affected a on a.id=link.dependency_id
      where link.tenant_id=${actor.tenant_id}::uuid
    ) select id from affected
  )`)
  if (cursor) rows = rows.where(sql<boolean>`(svc.name,svc.id)>(${cursor.name},${cursor.id}::uuid)`)
  return page.finish(
    await rows
      .orderBy('svc.name')
      .orderBy('svc.id')
      .limit(page.size + 1)
      .execute(),
    keyOf,
  )
}
export async function listOpsServices(
  tx: Tx,
  actor: Context,
  secret: string,
  query: OpsServiceQuery,
): Promise<OpsServiceList> {
  internalMember(actor)
  await requireFeature(tx, actor, 'SERVICE')
  const access = query.project_id ? await opsProject(tx, actor, query.project_id) : null
  return {
    ...(await servicePage(tx, actor, secret, query)),
    can_manage: access?.role === 'project_admin' && access.permissions.includes('project.configure'),
  }
}
export async function opsImpact(
  tx: Tx,
  actor: Context,
  secret: string,
  id: string,
  query: { cursor?: string; limit?: number },
): Promise<OpsImpact> {
  const root = await requireOpsService(tx, actor, id)
  return { ...(await servicePage(tx, actor, secret, query, root)), root_id: root.id }
}

export async function recordOpsChange(
  tx: Tx,
  actor: Context,
  type: 'service' | 'on_call_shift',
  row: { id: string; version: string },
  event: string,
) {
  const action = type + '.' + event
  await audit(tx, actor, {
    target_type: type,
    target_id: row.id,
    action,
    changes: { version: Number(row.version) },
  })
  await emitEvent(tx, {
    tenant_id: actor.tenant_id,
    actor_id: actor.user_id,
    aggregate_type: type,
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: action,
    correlation_id: actor.trace_id,
  })
}

async function validateService(tx: Tx, actor: Context, input: OpsServiceInput, id?: string) {
  const { team_id, owner_id, project_id, dependency_ids, escalation } = input
  const team = await tx
    .selectFrom('teams')
    .select('id')
    .where('id', '=', team_id)
    .forUpdate()
    .executeTakeFirst()
  if (!team) invalid('team_id', 'NOT_FOUND')
  const people = await respondersIn(tx, project_id)
    .where('u.id', 'in', [owner_id, escalation.backup_id])
    .execute()
  if (!people.some((p) => p.id === owner_id)) invalid('owner_id', 'RESPONDER_REQUIRED')
  const member = await tx
    .selectFrom('team_members')
    .select('id')
    .where('team_id', '=', team.id)
    .where('user_id', '=', escalation.backup_id)
    .executeTakeFirst()
  if (!member || !people.some((p) => p.id === escalation.backup_id))
    invalid('backup_id', 'RESPONDER_REQUIRED')
  if (id && dependency_ids.includes(id)) invalid('dependency_ids', 'SELF_REFERENCE')
  if (dependency_ids.length) {
    const found = await visibleServices(tx, actor)
      .select('svc.id')
      .where('svc.id', 'in', dependency_ids)
      .execute()
    if (found.length !== dependency_ids.length) invalid('dependency_ids', 'NOT_FOUND')
  }
}

export async function saveOpsService(
  tx: Tx,
  actor: Context,
  input: OpsServiceInput,
  id?: string,
  version?: number,
): Promise<OpsService> {
  const { project_id, name, criticality } = input
  await requireOpsAdmin(tx, actor, project_id)
  const original = id
    ? await tx
        .selectFrom('services')
        .selectAll()
        .where('id', '=', id)
        .where('project_id', '=', project_id)
        .forUpdate()
        .executeTakeFirst()
    : null
  if (id && !original) throw new Problem('NOT_FOUND')
  if (original) checkVersion(original.version, version)
  if (input.team_id !== original?.team_id) await requireFeature(tx, actor, 'GOALS')
  const tenant_id = actor.tenant_id
  const team_id = input.team_id.toLowerCase(),
    owner_id = input.owner_id.toLowerCase()
  const dependency_ids = input.dependency_ids.map((item) => item.toLowerCase())
  const escalation = { ...input.escalation, backup_id: input.escalation.backup_id.toLowerCase() }
  await validateService(tx, actor, { ...input, team_id, owner_id, dependency_ids, escalation }, original?.id)
  if (!original) await installOpsScheme(tx, tenant_id, project_id)
  const values = { project_id, name, criticality, team_id, owner_id }
  let saved: OpsServiceRow
  try {
    saved = original
      ? await tx
          .updateTable('services')
          .set({ ...values, version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` })
          .where('id', '=', original.id)
          .returningAll()
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('services')
          .values({ tenant_id, ...values })
          .returningAll()
          .executeTakeFirstOrThrow()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '23505') throw new Problem('CONFLICT')
    throw error
  }
  const service_id = saved.id
  await tx
    .insertInto('escalation_policies')
    .values({ tenant_id, service_id, version: saved.version, owner_id, team_id, ...escalation })
    .execute()
  // Редактор заменяет только доступные ему зависимости. Отзыв доступа к одному
  // проекту не должен удалять чужие рёбра при обновлении другого.
  if (original)
    await tx
      .deleteFrom('service_dependencies')
      .where('service_id', '=', service_id)
      .where('dependency_id', 'in', visibleServices(tx, actor).select('svc.id'))
      .execute()
  if (dependency_ids.length)
    await tx
      .insertInto('service_dependencies')
      .values(dependency_ids.map((dependency_id) => ({ tenant_id, service_id, dependency_id })))
      .execute()
  await recordOpsChange(tx, actor, 'service', saved, original ? 'updated' : 'created')
  return getOpsService(tx, actor, service_id)
}
