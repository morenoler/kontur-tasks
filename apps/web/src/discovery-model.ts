import type { DiscoveryConfig, IdeaField } from '../../../packages/contracts/src/discovery.js'
import type { Idea, IdeaPatch, NewIdea } from '../../../packages/contracts/src/ideas.js'
import type { DiscoveryLayout } from '../../../packages/contracts/src/discovery-options.js'

export const discoveryLayout = {
  LIST: 'list',
  MATRIX: 'matrix',
  STAGES: 'stages',
  TIMELINE: 'timeline',
} as const
export const layoutFromUrl = (part: string) =>
  (Object.keys(discoveryLayout) as DiscoveryLayout[]).find((key) => discoveryLayout[key] === part)
export const discoveryPath = (key: string, layout: DiscoveryLayout = 'LIST') =>
  '/discovery/' + encodeURIComponent(key) + '/' + discoveryLayout[layout]
export const ideasPath = (id: string) => '/projects/' + id + '/ideas'
export const ideaPath = (id: string) => '/ideas/' + encodeURIComponent(id)
export const settingsPath = (id: string) => '/projects/' + id + '/discovery'
export const levelNames = ['subtask', 'task', 'epic'] as const
export const levelName = (level: number) => levelNames[level + 1] ?? 'task'
export const decimalText = (value: string | null, locale: string) =>
  value === null ? '—' : locale === 'ru' ? value.replace('.', ',') : value
export const effortBand = (effort: number | null) =>
  effort === null ? null : effort <= 1 ? 'light' : effort <= 3 ? 'medium' : 'heavy'

export const effortBands = ['light', 'medium', 'heavy'] as const
export function matrixGroups<T extends Pick<Idea, 'effort' | 'impact'>>(items: T[]) {
  const groups = new Map<string, T[]>()
  const missing: T[] = []
  const placed: T[] = []
  for (const item of items) {
    const band = effortBand(item.effort)
    if (band === null || item.impact === null) {
      missing.push(item)
      continue
    }
    placed.push(item)
    const key = item.impact + '/' + band
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return { placed, groups, missing }
}

export function customValues(
  fields: IdeaField[],
  input: Record<string, string>,
  original: Idea['fields'] = {},
) {
  const values: NonNullable<NewIdea['fields']> = {}
  for (const { key, kind } of fields) {
    const raw = (input[key] ?? '').trim()
    const value = !raw ? null : kind === 'NUMBER' ? Number(raw) : kind === 'BOOLEAN' ? raw === 'true' : raw
    if ((original[key] ?? null) !== value) values[key] = value
  }
  return values
}

export function blankIdea(config: DiscoveryConfig, user: string, item?: Idea) {
  const text = (raw?: string | number | null) => String(raw ?? '')
  return {
    title: item?.title ?? '',
    type_id: item?.type_id ?? config.types.find((t) => t.active)?.id ?? '',
    owner_id: item ? (item.owner_id ?? '') : user,
    problem: item?.problem ?? '',
    hypothesis: item?.hypothesis ?? '',
    expected_effect: item?.expected_effect ?? '',
    metric: item?.metric ?? '',
    target: text(item?.target),
    reach: text(item?.reach),
    impact: text(item?.impact),
    confidence_pct: text(item?.confidence_pct),
    effort: text(item?.effort),
    rank_value: text(item?.rank_value),
    start_date: item?.start_date ?? '',
    end_date: item?.end_date ?? '',
    mode: item?.mode ?? 'COUNT',
    level: text(item?.level ?? 0),
    fields: Object.fromEntries(
      Object.entries(item?.fields ?? {}).map(([key, value]) => [key, String(value)]),
    ),
  }
}

export type IdeaDraft = ReturnType<typeof blankIdea>
const optionalNumber = (value: string) => (value.trim() === '' ? null : Number(value))
export function ideaBody(draft: IdeaDraft, fields: IdeaField[], original?: Idea): NewIdea {
  return {
    title: draft.title.trim(),
    type_id: draft.type_id,
    owner_id: draft.owner_id,
    problem: draft.problem.trim(),
    hypothesis: draft.hypothesis.trim(),
    expected_effect: draft.expected_effect.trim(),
    metric: draft.metric.trim(),
    target: Number(draft.target),
    reach: optionalNumber(draft.reach),
    impact: optionalNumber(draft.impact) as Idea['impact'],
    confidence_pct: optionalNumber(draft.confidence_pct),
    effort: optionalNumber(draft.effort),
    ...(draft.rank_value && { rank_value: Number(draft.rank_value) }),
    start_date: draft.start_date || null,
    end_date: draft.end_date || null,
    mode: draft.mode,
    level: Number(draft.level),
    fields: customValues(fields, draft.fields, original?.fields),
  }
}
export function ideaChanges(input: NewIdea, original: Idea): IdeaPatch {
  const entries = Object.entries(input).filter(([key, value]) =>
    key === 'fields' ? Object.keys(input.fields ?? {}).length > 0 : value !== original[key as keyof Idea],
  )
  return Object.fromEntries(entries)
}

const day = (date: string) => Date.parse(date + 'T00:00:00Z') / 86400000
export function timelineExtent(rows: Pick<Idea, 'start_date' | 'end_date'>[]) {
  const dates = rows
    .flatMap((row) => [row.start_date, row.end_date])
    .filter((s): s is string => !!s)
    .sort()
  if (!dates.length) return null
  const start = dates[0]!,
    end = dates.at(-1)!
  const length = day(end) - day(start) + 1
  return {
    start,
    end,
    position(row: Pick<Idea, 'start_date' | 'end_date'>) {
      const a = row.start_date ?? row.end_date,
        b = row.end_date ?? row.start_date
      if (!a || !b) return null
      return {
        left: (100 * (day(a) - day(start))) / length + '%',
        width: (100 * (day(b) - day(a) + 1)) / length + '%',
      }
    },
  }
}
