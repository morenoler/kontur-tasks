import { knownTimezone } from './organization.js'
import { localMinute } from './field-model.js'
import type { OnCallShiftInput } from '../../../packages/contracts/src/ops-services.js'

export type OpsTab = 'overview' | 'duty' | 'incidents' | 'problems' | 'changes' | 'connections'
export function opsHref(projectKey: string, service: string, tab: OpsTab, record?: string) {
  const params = new URLSearchParams({ service, tab })
  if (record && tab === 'incidents') params.set('incident', record)
  if (record && tab === 'changes') params.set('change', record)
  return '/p/' + encodeURIComponent(projectKey) + '/ops?' + params
}
export function delayIssue(backup: number, owner: number) {
  return (
    !Number.isInteger(backup) ||
    !Number.isInteger(owner) ||
    backup <= 0 ||
    backup >= owner ||
    owner > 2147483647
  )
}
export function wallInput(instant: string, zone: string) {
  const iso = new Date(instant).toISOString()
  return localMinute(iso, zone) + iso.slice(16, -1).replace(/\.000$/, '')
}
export function wallTimes(value: string, zone: string) {
  if (!knownTimezone(zone) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/.test(value)) return []
  const wall = Date.parse(value + 'Z')
  if (!Number.isFinite(wall) || !new Date(wall).toISOString().startsWith(value)) return []
  const results = new Set<string>()
  // Probe both sides of any zone transition, then verify every inverse in local time.
  for (const offset of [-36, 0, 36]) {
    const reference = new Date(wall + offset * 3600000)
    const local = Date.parse(wallInput(reference.toISOString(), zone) + 'Z')
    const instant = new Date(wall - (local - reference.getTime())).toISOString()
    if (Date.parse(wallInput(instant, zone) + 'Z') === wall) results.add(instant)
  }
  return [...results].sort()
}
type Range = Pick<OnCallShiftInput, 'start_at' | 'end_at' | 'override'> & { id: string }
export function shiftIssue(shifts: Range[], id: string, start?: string, end?: string, override = false) {
  const from = Date.parse(start ?? ''),
    to = Date.parse(end ?? '')
  if (!(from < to)) return 'invalidPeriod'
  if (
    override &&
    shifts.some(
      (row) =>
        row.id !== id && row.override && Date.parse(row.start_at) < to && from < Date.parse(row.end_at),
    )
  )
    return 'overlap'
  return null
}
