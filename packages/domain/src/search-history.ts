import { sql } from 'kysely'
import type { Condition } from './jql.js'
export function historical(clause: Condition, instant: string, midnight: string, value?: string) {
  const key = clause.field === 'status' ? 'status_id' : 'assignee_id'
  const column = clause.field === 'status' ? sql`i.status_id` : sql`i.assignee_id`
  const after = clause.after
  const bound =
    after?.kind === 'relative'
      ? sql`(${instant}::timestamptz + ${Number(after.text)}::integer * interval '1 hour')`
      : sql`${after?.kind === 'startOfDay' ? midnight : (after?.text ?? '-infinity')}::timestamptz`
  const at = sql`${instant}::timestamptz`
  const before = sql`h.before_data->>${key}::text`
  const next = sql`h.after_data->>${key}::text`
  // Creation starts an interval but does not count as a change. Ignore
  // assignments that write the same value again and unrelated history rows.
  const changed = sql`h.tenant_id=i.tenant_id and h.issue_id=i.id and h.kind<>'issue.created'
 and h.before_data ? ${key}::text and h.after_data ? ${key}::text
 and (${before}) is distinct from (${next})`
  if (clause.operator === 'CHANGED')
    return sql`exists(select from public.issue_changes h
 where ${changed} and h.occurred_at>${bound} and h.occurred_at<=${at})`
  // Intervals are [start,end). A value lost exactly on the lower boundary
  // is not a match. Derive the value at the cursor's time even after an edit.
  return sql`(${bound}<${at} and i.created_at<=${at} and exists(
 with edits as (
 select h.occurred_at as finish,lag(h.occurred_at,1,i.created_at) over(order by h.issue_version) as begin_at,
 ${before} as prior from public.issue_changes h where ${changed})
 select from edits where prior=${value}::text and finish>${bound} and begin_at<=${at} and begin_at<finish
 union all select where ${column}=${value}::uuid and not exists(select from edits where finish>${at})
 ))`
}
