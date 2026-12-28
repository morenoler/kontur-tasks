import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { listActiveTenantIds, withTenant, type Db, type Tx } from '../../db/src/index.js'
import type { EscalationRow } from '../../db/src/ops-services-schema.js'
import type { IncidentEscalations, EscalationStep } from '../../contracts/src/ops-services.js'
import type { Context } from './context.js'
import { Problem } from './errors.js'
import { emitEvent } from './events.js'
import { hasFeature } from './features.js'
import { issueVisible, requireIssue } from './permissions.js'
import { requireOpsService, respondersIn } from './ops-services.js'
import { dutyFor } from './ops-shifts.js'

type Incident = {
  id: string
  tenant_id: string
  issue_id: string
  project_id: string
  service_id: string
  created_at: Date
  active: boolean
}
async function installed(tx: Tx) {
  return (
    await sql<{
      enabled: boolean
    }>`select to_regclass('public.incident_escalations') is not null as enabled`.execute(tx)
  ).rows[0]!.enabled
}

async function incident(tx: Tx, id: string, lock = false) {
  const { rows } =
    await sql<Incident>`select d.id,d.tenant_id,d.issue_id,d.project_id,d.service_id,d.created_at,
      (d.acknowledged_at is null and d.recovered_at is null and d.closed_at is null
       and i.archived_at is null and i.deleted_at is null and i.purged_at is null
       and p.archived_at is null and s.category<>'DONE') as active
    from public.incident_details d
      join public.issues i on i.tenant_id=d.tenant_id and i.id=d.issue_id and i.project_id=d.project_id
      join public.statuses s on s.tenant_id=i.tenant_id and s.id=i.status_id
      join public.projects p on p.tenant_id=i.tenant_id and p.id=i.project_id
    where d.id=${id}::uuid ${lock ? sql`for update of i,d` : sql``}`.execute(tx)
  if (!rows[0]) throw new Problem('NOT_FOUND')
  return rows[0]
}

const update = { version: sql<string>`version+1`, updated_at: sql<Date>`clock_timestamp()` }
export async function stopIncidentEscalation(tx: Tx, incidentId: string, at = new Date()) {
  if (!(await installed(tx))) return
  await tx
    .updateTable('incident_escalations')
    .set({ ...update, result: 'CANCELLED', processed_at: at })
    .where('incident_id', '=', incidentId)
    .where('result', '=', 'PENDING')
    .execute()
}

async function allowed(tx: Tx, item: Incident, step: EscalationRow) {
  const user_id = step.recipient_id
  if (!user_id) return false
  const allowed = await respondersIn(tx, item.project_id)
    .where('u.id', '=', user_id)
    .where(
      sql<boolean>`exists(select from public.issues target where target.id=${item.issue_id}::uuid
          and ${issueVisible({ tenant_id: item.tenant_id, user_id }, 'target')})`,
    )
    .where(
      sql<boolean>`exists(select from public.escalation_policies pol where pol.id=${step.policy_id}::uuid
      and (pol.owner_id=u.id or exists (select from public.team_members member
        where member.tenant_id=pol.tenant_id and member.team_id=pol.team_id and member.user_id=u.id)))`,
    )
    .executeTakeFirst()
  return Boolean(allowed)
}

// У вызова свой тип. Он доставляется внутри приложения синхронно и не создаёт
// отложенных писем или push-уведомлений, которые могли бы уйти после подтверждения.
async function deliver(tx: Tx, item: Incident, row: EscalationRow, now: Date) {
  const eligible = await allowed(tx, item, row)
  const common = { tenant_id: item.tenant_id, actor_id: row.actor_id, correlation_id: randomUUID() }
  const event_id = await emitEvent(tx, {
    ...common,
    aggregate_type: 'incident_escalation',
    aggregate_id: row.id,
    aggregate_version: Number(row.version) + 1,
    event_type: eligible ? 'incident.escalated' : 'incident.escalation_blocked',
    payload: { incident_id: item.id, step: row.step },
  })
  let notification_id: string | null = null
  if (eligible && row.recipient_id) {
    const notice = await tx
      .insertInto('notifications')
      .values({
        tenant_id: item.tenant_id,
        event_id,
        actor_id: row.actor_id,
        user_id: row.recipient_id,
        issue_id: item.issue_id,
        kind: 'INCIDENT',
        channel: 'IN_APP',
        created_at: now,
        comment_id: null,
      })
      .returning(['id', 'version'])
      .executeTakeFirstOrThrow()
    notification_id = notice.id
    await emitEvent(tx, {
      ...common,
      aggregate_type: 'notification',
      aggregate_id: notice.id,
      aggregate_version: notice.version,
      event_type: 'notification.created',
      causation_id: event_id,
    })
  }
  await tx
    .updateTable('incident_escalations')
    .set({
      ...update,
      result: eligible ? 'SENT' : 'BLOCKED',
      notification_id,
      processed_at: now,
      sent_at: eligible ? now : null,
    })
    .where('id', '=', row.id)
    .where('result', '=', 'PENDING')
    .returning('id')
    .executeTakeFirstOrThrow()
}

// Транзакция удерживает блокировки инцидента и задачи до отправки и записи
// результата. Параллельное подтверждение и повторный worker сериализуются.
async function advance(tx: Tx, id: string, now: Date) {
  const pending = await tx
    .selectFrom('incident_escalations')
    .selectAll()
    .where('incident_id', '=', id)
    .where('result', '=', 'PENDING')
    .where('scheduled_at', '<=', now)
    .orderBy('scheduled_at')
    .orderBy('id')
    .forUpdate()
    .execute()
  let count = 0
  for (const row of pending) {
    const item = await incident(tx, id, true)
    if (!item.active) {
      await stopIncidentEscalation(tx, id, now)
      break
    }
    await deliver(tx, item, row, now)
    count++
  }
  return count
}

export async function startIncidentEscalation(tx: Tx, actor: Context, incidentId: string, at?: Date) {
  if (!(await installed(tx))) return
  const item = await incident(tx, incidentId, true)
  if (!item.active) return
  const service = await tx
    .selectFrom('services')
    .selectAll()
    .where('id', '=', item.service_id)
    .where('project_id', '=', item.project_id)
    .forShare()
    .executeTakeFirstOrThrow()
  const policy = await tx
    .selectFrom('escalation_policies')
    .selectAll()
    .where('service_id', '=', item.service_id)
    .where('version', '=', service.version)
    .executeTakeFirstOrThrow()
  const duty = await dutyFor(tx, service, item.created_at)
  const stages: [EscalationStep, string, number][] = [
    ['ON_CALL', duty.responder?.id ?? policy.owner_id, 0],
    ['BACKUP', policy.backup_id, policy.backup_after_seconds],
    ['OWNER', policy.owner_id, policy.owner_after_seconds],
  ]
  await tx
    .insertInto('incident_escalations')
    .values(
      stages.map(([step, recipient_id, delay]) => ({
        tenant_id: item.tenant_id,
        incident_id: item.id,
        policy_id: policy.id,
        actor_id: actor.user_id,
        step,
        recipient_id,
        channel: 'IN_APP' as const,
        result: 'PENDING' as const,
        scheduled_at: new Date(item.created_at.getTime() + delay * 1000),
        processed_at: null,
        sent_at: null,
        notification_id: null,
      })),
    )
    .onConflict((c) => c.columns(['tenant_id', 'incident_id', 'step']).doNothing())
    .execute()
  await advance(tx, item.id, at ?? new Date(Math.max(Date.now(), item.created_at.getTime())))
}

export async function tickIncidentEscalations(db: Db, now = new Date()) {
  let total = 0
  for (const tenant_id of await listActiveTenantIds(db)) {
    total += await withTenant(db, tenant_id, async (tx) => {
      if (!(await installed(tx)) || !(await hasFeature(tx, { tenant_id }, 'SERVICE'))) return 0
      const { rows } = await sql<{ id: string }>`select d.id from public.incident_details d
        join public.issues i on i.tenant_id=d.tenant_id and i.id=d.issue_id
        where d.tenant_id=${tenant_id}::uuid and exists(
          select from public.incident_escalations e where e.tenant_id=d.tenant_id and e.incident_id=d.id
            and e.result='PENDING' and e.scheduled_at<=${now})
        order by d.id limit 100 for update of i,d skip locked`.execute(tx)
      let count = 0
      for (const row of rows) count += await advance(tx, row.id, now)
      return count
    })
  }
  return total
}

export async function incidentEscalations(tx: Tx, actor: Context, id: string): Promise<IncidentEscalations> {
  const item = await incident(tx, id)
  await requireOpsService(tx, actor, item.service_id)
  const grant = await requireIssue(tx, actor, item.issue_id)
  if (grant.archived_at) throw new Problem('NOT_FOUND')
  const rows = await tx
    .selectFrom('incident_escalations as e')
    .leftJoin('users as u', 'u.id', 'e.recipient_id')
    .select([
      'e.id',
      'e.step',
      'e.channel',
      'e.recipient_id',
      'u.name as recipient_name',
      'e.result',
      'e.scheduled_at',
      'e.sent_at',
    ])
    .where('e.incident_id', '=', id)
    .orderBy('e.scheduled_at')
    .execute()
  return {
    incident_id: id,
    data: rows.map((row) => ({
      ...row,
      scheduled_at: row.scheduled_at.toISOString(),
      sent_at: row.sent_at?.toISOString() ?? null,
    })),
  }
}
