import type { ReportSeries } from '../../../packages/contracts/src/reports.js'

type Marker = ReportSeries['markers'][number]
type Group = { first: Marker; position: number; count: number; mixed: boolean }

export function chartTicks(max: number, unit: ReportSeries['unit']) {
  const divisions = unit === 'COUNT' ? Math.min(4, max) : 4
  return Array.from({ length: divisions + 1 }, (_, i) => {
    const value = (i * max) / divisions
    return unit === 'COUNT' ? Math.round(value) : value
  })
}

// Markers arrive in event order. A circle spans ten SVG units. Keep the
// first time in each group, and leave all individual events in the detail.
export function groupMarkers(events: Marker[], origin: number, duration: number) {
  const groups: Group[] = []
  for (const event of events) {
    const elapsed = Date.parse(event.at) - origin
    if (elapsed < 0 || elapsed > duration) continue
    const position = duration ? 68 + (elapsed / duration) * 530 : 333
    const prev = groups.at(-1)
    if (prev && position - prev.position < 12) {
      prev.count++
      if (prev.first.kind !== event.kind) prev.mixed = true
    } else groups.push({ first: event, position, count: 1, mixed: false })
  }
  return groups
}
