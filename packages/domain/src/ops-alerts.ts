import type { Tx } from '../../db/src/index.js'
import type { GroupRow } from '../../db/src/ops-incident-schema.js'
import { alertInput, type AlertResult, type AlertInput } from '../../contracts/src/ops-incidents.js'
import { activeContext, type Context } from './context.js'
import { requireFeature } from './features.js'
import { invalid, checkVersion, Problem } from './errors.js'
import { lockProject } from './issues.js'
import { requireIssue } from './permissions.js'
import { createOpsIssue } from './ops-issues.js'
import { sourceKey } from './ops-sources.js'
import { requireOpsService } from './ops-services.js'
import { changedAt, type IntegrationVault } from './integrations.js'
import { startIncidentEscalation } from './ops-escalations.js'
import { emitEvent } from './events.js'

async function open(tx: Tx, actor: Context, group: GroupRow, project_id: string) {
  const { id: issue_id } = await createOpsIssue(tx, actor, project_id, 'INCIDENT', group.summary, '')
  const tenant_id = actor.tenant_id
  const row = await tx
    .insertInto('incident_details')
    .values({
      tenant_id,
      service_id: group.service_id,
      issue_id,
      project_id,
      severity: group.severity,
      started_at: group.first_at,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await tx
    .updateTable('alert_groups')
    .set({ incident_id: row.id, ...changedAt })
    .where('id', '=', group.id)
    .execute()
  await startIncidentEscalation(tx, actor, row.id)
  await emitEvent(tx, {
    tenant_id,
    actor_id: actor.user_id,
    aggregate_type: 'incident',
    aggregate_id: row.id,
    aggregate_version: row.version,
    event_type: 'incident.opened',
    correlation_id: actor.trace_id,
    payload: { issue_id, service_id: group.service_id, severity: group.severity },
  })
  return row.id
}

export async function alertGroupAccess(tx: Tx, actor: Context, id: string) {
  const g = await tx.selectFrom('alert_groups').selectAll().where('id', '=', id).executeTakeFirst()
  if (!g) throw new Problem('NOT_FOUND')
  const service = await requireOpsService(tx, actor, g.service_id, 'respond')
  if (g.incident_id) {
    const incident = await tx
      .selectFrom('incident_details')
      .select('issue_id')
      .where('id', '=', g.incident_id)
      .executeTakeFirstOrThrow()
    await requireIssue(tx, actor, incident.issue_id)
  }
  return service
}
export async function openIncident(tx: Tx, actor: Context, id: string, version: number) {
  const service = await alertGroupAccess(tx, actor, id)
  await lockProject(tx, actor, service.project_id, true)
  const group = await tx
    .selectFrom('alert_groups')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  checkVersion(group.version, version)
  if (group.incident_id || group.recovered_at) throw new Problem('CONFLICT')
  return open(tx, actor, group, service.project_id)
}

async function joinGroup(tx: Tx, actor: Context, input: AlertInput) {
  const { service_id, fingerprint, severity, summary } = input
  const at = new Date(input.occurred_at)
  const existing = await tx
    .selectFrom('alert_groups')
    .selectAll()
    .where('service_id', '=', service_id)
    .where('fingerprint', '=', fingerprint)
    .where('recovered_at', 'is', null)
    .forUpdate()
    .executeTakeFirst()
  if (!existing) {
    if (input.kind === 'RECOVERY') throw new Problem('CONFLICT')
    return tx
      .insertInto('alert_groups')
      .values({
        tenant_id: actor.tenant_id,
        service_id,
        fingerprint,
        severity,
        summary,
        first_at: at,
        last_at: at,
        recovered_at: null,
        incident_id: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
  }
  const restored = input.kind === 'RECOVERY'
  if (restored && at < existing.last_at) throw new Problem('CONFLICT')
  const worse = !restored && severity < existing.severity
  const group = await tx
    .updateTable('alert_groups')
    .set({
      ...changedAt,
      ...(worse && { severity, summary }),
      ...(restored && { recovered_at: at }),
      first_at: at < existing.first_at ? at : existing.first_at,
      last_at: at > existing.last_at ? at : existing.last_at,
      event_count: existing.event_count + 1,
    })
    .where('id', '=', existing.id)
    .returningAll()
    .executeTakeFirstOrThrow()
  if (group.incident_id && (worse || at < existing.first_at))
    await tx
      .updateTable('incident_details')
      .set({ ...changedAt, severity: group.severity, started_at: group.first_at })
      .where('id', '=', group.incident_id)
      .where('closed_at', 'is', null)
      .execute()
  return group
}

export async function receiveAlert(
  tx: Tx,
  tenant_id: string,
  connection_id: string,
  trace_id: string,
  vault: IntegrationVault,
  raw: Buffer,
  authenticate: (secret: string) => void,
): Promise<AlertResult> {
  await requireFeature(tx, { tenant_id }, 'SERVICE')
  const source = await tx
    .selectFrom('alert_connections')
    .selectAll()
    .where('id', '=', connection_id)
    .where('active', '=', true)
    .forShare()
    .executeTakeFirst()
  if (!source) throw new Problem('UNAUTHENTICATED')
  authenticate(vault.open(tenant_id, sourceKey(source.id), source.sealed_key).signing_secret)
  let data: unknown
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
  } catch {
    throw new Problem('BAD_REQUEST')
  }
  const valid = alertInput.safeParse(data)
  if (!valid.success) invalid('alert')
  const input = valid.data
  if (input.service_id.toLowerCase() !== source.service_id) throw new Problem('FORBIDDEN')
  const actor = await activeContext(tx, { tenant_id, user_id: source.author_id, trace_id })
  const service = await requireOpsService(tx, actor, source.service_id, 'respond')
  // Same order as an operator's command. A project row is also the allocator
  // of issue keys and serializes simultaneous openings through two sources.
  await lockProject(tx, actor, service.project_id, true)
  await requireOpsService(tx, actor, source.service_id, 'respond')
  const prior = await tx
    .selectFrom('service_alerts')
    .select(['id', 'group_id', 'incident_id'])
    .where('connection_id', '=', source.id)
    .where('external_event_id', '=', input.external_event_id)
    .executeTakeFirst()
  if (prior) return prior
  const group = await joinGroup(tx, actor, input)
  let incident_id = group.incident_id
  if (!incident_id && !group.recovered_at && group.severity <= 'SEV2')
    incident_id = await open(tx, actor, group, service.project_id)
  const { summary, kind, severity, external_event_id } = input
  return tx
    .insertInto('service_alerts')
    .values({
      tenant_id,
      connection_id,
      service_id: source.service_id,
      external_event_id,
      group_id: group.id,
      incident_id,
      kind,
      summary,
      severity,
      occurred_at: new Date(input.occurred_at),
    })
    .returning(['id', 'group_id', 'incident_id'])
    .executeTakeFirstOrThrow()
}
