import type { Tx } from '../../db/src/index.js'
export interface Subject {
  tenant_id: string
  user_id: string
  trace_id: string
}
export async function audit(
  tx: Tx,
  ctx: Subject,
  data: {
    target_type: string
    target_id: string | null
    action: string
    changes?: Record<string, unknown>
    subject_id?: string | null
    outcome?: 'SUCCESS' | 'DENIED' | 'ERROR'
  },
) {
  await tx
    .insertInto('audit_log')
    .values({
      tenant_id: ctx.tenant_id,
      actor_id: ctx.user_id,
      trace_id: ctx.trace_id,
      target_type: data.target_type,
      target_id: data.target_id,
      action: data.action,
      changes: data.changes ?? {},
      subject_id: data.subject_id ?? null,
      outcome: data.outcome ?? 'SUCCESS',
    })
    .execute()
}
