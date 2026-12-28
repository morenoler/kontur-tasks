import { sql, type RawBuilder } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/ops-change-schema.js'
import type { Subject } from './audit.js'

// Approval notices can remain queued long after the proposed round changed.
// The shared inbox, SSE stream and outbound delivery must all recheck the
// current assignment and the responder's explicit permission on the project.
function pending(user: RawBuilder<unknown>, issue: RawBuilder<unknown>) {
  return sql<boolean>`exists(
    select from public.change_windows w
    join public.change_voters v on v.tenant_id=w.tenant_id and v.change_id=w.id and v.round=w.round
    join public.project_access responder on responder.tenant_id=w.tenant_id
      and responder.project_id=w.project_id and responder.user_id=v.user_id
    where w.tenant_id=e.tenant_id and w.id=e.aggregate_id and w.issue_id=${issue}
      and w.round::text=e.payload->>'round' and w.state='PENDING'
      and e.event_type='change.review_requested' and public.module_enabled(w.tenant_id,'SERVICE')
      and v.user_id=${user} and v.decision is null and w.author_id<>v.user_id
      and responder.role<>'guest' and 'incident.respond'=any(responder.allows)
      and not (responder.denies && array['incident.respond','project.view']::text[])
  )`
}

export function changeNoticeVisible() {
  return sql<boolean>`(n.kind<>'APPROVAL' or exists(
    select from public.outbox_events e where e.tenant_id=n.tenant_id and e.id=n.event_id
    and (e.aggregate_type<>'change_window' or ${pending(sql`n.user_id`, sql`n.issue_id`)})
  ))`
}

export async function activeChangeVoters(
  tx: Tx,
  ctx: Subject,
  issue: string,
  eventId: string,
  ids: Set<string>,
) {
  const rows = await tx
    .selectFrom('outbox_events as e')
    .innerJoin('change_voters as voter', 'voter.change_id', 'e.aggregate_id')
    .select('voter.user_id')
    .where('e.tenant_id', '=', ctx.tenant_id)
    .where('e.id', '=', eventId)
    .where('e.aggregate_type', '=', 'change_window')
    .where('voter.user_id', 'in', [...ids])
    .where(sql<boolean>`voter.round::text=e.payload->>'round'`)
    .where(pending(sql`voter.user_id`, sql`${issue}::uuid`))
    .execute()
  return new Set(rows.map((row) => row.user_id))
}
