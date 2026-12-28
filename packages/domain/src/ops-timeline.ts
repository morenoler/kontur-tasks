import type { Tx } from '../../db/src/index.js'
import type { IncidentRow } from '../../db/src/ops-incident-schema.js'
import type { TimelineItem } from '../../contracts/src/ops-incidents.js'
import type { Context } from './context.js'
import { sql } from 'kysely'
import { commentVisible, issueVisible } from './permissions.js'

// Query the sources of truth. A deleted or inaccessible comment must disappear,
// even when an incident was linked to another ticket before the edit.
export async function incidentTimeline(tx: Tx, ctx: Context, d: IncidentRow): Promise<TimelineItem[]> {
  const tenant = sql`${ctx.tenant_id}::uuid`,
    incident = sql`${d.id}::uuid`,
    issue = sql`${d.issue_id}::uuid`
  const events = await sql<Omit<TimelineItem, 'at'> & { at: Date }>`
 WITH history AS (
   SELECT a.id,a.kind,a.occurred_at AS at,a.severity||' · '||a.summary AS text,NULL::text AS author
   FROM public.service_alerts a JOIN public.alert_groups g ON g.id=a.group_id AND g.tenant_id=a.tenant_id
   WHERE a.tenant_id=${tenant} AND g.incident_id=${incident}
   UNION ALL
   SELECT h.id,CASE WHEN s.code='INCIDENT_ACKNOWLEDGED' THEN 'ACK' ELSE 'TRANSITION' END,h.occurred_at,
     CASE WHEN ${ctx.locale.startsWith('en')}::boolean THEN s.name_en ELSE s.name END,u.name
   FROM public.issue_changes h JOIN public.statuses s ON s.tenant_id=h.tenant_id AND s.id::text=h.after_data->>'status_id'
     JOIN public.users u ON u.id=h.actor_id
   WHERE h.tenant_id=${tenant} AND h.issue_id=${issue} AND h.kind IN ('issue.created','issue.transitioned')
   UNION ALL
   SELECT c.id,'COMMENT',c.created_at,c.body,u.name FROM public.comments c JOIN public.users u ON u.id=c.author_id
   WHERE c.tenant_id=${tenant} AND c.issue_id=${issue} AND c.deleted_at IS NULL AND ${commentVisible(ctx)}
   UNION ALL
   SELECT e.id,'ESCALATION',e.processed_at,e.step||' · '||e.result,u.name FROM public.incident_escalations e
   LEFT JOIN public.users u ON u.id=e.recipient_id
   WHERE e.tenant_id=${tenant} AND e.incident_id=${incident} AND e.result IN ('SENT','BLOCKED')
   UNION ALL
   SELECT x.id,'UPDATE',x.created_at,x.impact||' · '||to_char(x.next_update_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI "UTC"'),u.name
   FROM public.incident_updates x JOIN public.users u ON u.id=x.author_id
   WHERE x.tenant_id=${tenant} AND x.incident_id=${incident}
   UNION ALL
   SELECT a.id,'ACTION',a.created_at,i.key||' · '||i.summary,u.name FROM public.incident_actions a
   JOIN public.issues i ON i.id=a.issue_id JOIN public.users u ON u.id=a.author_id
   WHERE a.tenant_id=${tenant} AND a.incident_id=${incident} AND ${issueVisible(ctx)}
   UNION ALL
   SELECT l.id,'LINK',l.created_at,i.key||' · '||r.public_summary,u.name FROM public.incident_requests l
   JOIN public.service_requests r ON r.id=l.request_id JOIN public.issues i ON i.id=r.issue_id
   JOIN public.users u ON u.id=l.author_id
   WHERE l.tenant_id=${tenant} AND l.incident_id=${incident} AND ${issueVisible(ctx)}
   UNION ALL
   SELECT e.id,'REVIEW',e.occurred_at,CASE WHEN ${ctx.locale.startsWith('en')}::boolean THEN 'Incident review updated' ELSE 'Разбор инцидента обновлён' END,u.name FROM public.outbox_events e
   JOIN public.users u ON u.id=e.actor_id WHERE e.tenant_id=${tenant} AND e.aggregate_type='incident' AND e.aggregate_id=${incident} AND e.event_type='incident.reviewed'
 )
 SELECT * FROM history ORDER BY at DESC,id DESC`.execute(tx)
  return events.rows.map((e) => ({ ...e, at: e.at.toISOString() }))
}
