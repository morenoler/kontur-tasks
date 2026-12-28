import { maxReportDays, reportQuery, type ReportQuery } from '../../../packages/contracts/src/reports.js'
import { defaultsFor, readyToQuery, reportKinds } from './analytics-model.js'
import { knownTimezone } from './organization.js'

const keys = new Set(['report', 'from', 'to', 'timezone', 'jql', 'unit', 'settings'])
const units = new Set(['BURNUP', 'BURNDOWN', 'EPIC', 'RELEASE'])

const options: Partial<Record<ReportQuery['report'], readonly string[]>> = {
  EPIC: ['epic_id'],
  RELEASE: ['release_id'],
  CUSTOM: ['metric', 'group_fields', 'period', 'overdue'],
  DELIVERY: ['service', 'environment'],
}

export function validReportDates(from: string, to: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(from) || !/^\d{4}-\d\d-\d\d$/.test(to)) return false
  // Date-only strings are interpreted at UTC midnight, independent of local DST.
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000
  return span >= 0 && span <= maxReportDays
}

export function reportParams(input: ReportQuery) {
  const query = new URLSearchParams({
    report: input.report,
    from: input.from,
    to: input.to,
    timezone: input.timezone,
  })
  if (input.unit && units.has(input.report)) query.set('unit', input.unit)
  if (input.filters?.jql && input.report !== 'DELIVERY') query.set('jql', input.filters.jql)
  if (input.settings) query.set('settings', JSON.stringify(input.settings))
  return query
}

// Only the current project supplies the source ID. A link can describe a
// selection, but never select a different tenant, source, job or cached run.
export function projectReport(
  query: URLSearchParams,
  fallback: ReportQuery,
  integrations: boolean,
): ReportQuery | null {
  for (const key of query.keys()) if (!keys.has(key) || query.getAll(key).length !== 1) return null
  const report = reportKinds('PROJECT').find((k) => k === (query.get('report') ?? fallback.report))
  if (!report || (report === 'DELIVERY' && (!integrations || query.has('jql')))) return null
  if (query.has('unit') && !units.has(report)) return null
  const raw = query.get('settings')
  let settings: unknown = defaultsFor(report)
  if (raw !== null) {
    if (raw.length > 4096) return null
    try {
      settings = JSON.parse(raw)
    } catch {
      return null
    }
  }
  const parsed = reportQuery.safeParse({
    source_type: 'PROJECT',
    source_id: fallback.source_id,
    report,
    from: query.get('from') ?? fallback.from,
    to: query.get('to') ?? fallback.to,
    timezone: query.get('timezone') ?? fallback.timezone,
    ...(units.has(report) && { unit: query.get('unit') ?? 'COUNT' }),
    ...(settings !== undefined && { settings }),
    ...(query.has('jql') && { filters: { jql: query.get('jql') } }),
  })
  if (!parsed.success) return null
  const input = parsed.data
  if (input.settings && Object.keys(input.settings).some((k) => !options[report]?.includes(k))) return null
  if (
    !validReportDates(input.from, input.to) ||
    !knownTimezone(input.timezone) ||
    !readyToQuery(report, input.settings)
  )
    return null
  return input
}
