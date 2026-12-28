import type { Incident, IncidentUpdateInput } from '../../../packages/contracts/src/ops-incidents.js'

export function canCloseIncident(
  incident: Pick<Incident, 'state' | 'severity' | 'review'> & { actions: readonly unknown[] },
) {
  if (incident.state !== 'RECOVERED') return false
  if (incident.severity !== 'SEV1' && incident.severity !== 'SEV2') return true
  const { timeline, lessons, no_actions_reason } = incident.review
  return !!(
    timeline.trim() &&
    lessons.trim() &&
    Boolean(incident.actions.length) !== Boolean(no_actions_reason.trim())
  )
}
export function publication(
  text: string,
  time: string | undefined,
  selected: string[],
  allowed: string[],
  confirmed: boolean,
  now: number,
): IncidentUpdateInput | null {
  const impact = text.trim()
  if (
    !confirmed ||
    !time ||
    !(Date.parse(time) > now) ||
    !impact ||
    impact.length > 2000 ||
    !selected.length ||
    selected.length > 100 ||
    new Set(selected).size !== selected.length ||
    selected.some((id) => !allowed.includes(id))
  )
    return null
  return { impact, next_update_at: time, request_ids: selected, confirmed: true }
}
export function alertPath(tenant: string) {
  return '/api/v1/tenants/' + encodeURIComponent(tenant) + '/ops/alerts'
}
