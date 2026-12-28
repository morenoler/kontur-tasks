import type { Dashboard, LayoutReview, ReviewedLayout } from '../../../packages/contracts/src/dashboards.js'
import { widgetLayout, type Slot } from './analytics-model.js'

export interface LayoutRow {
  key: string
  slot: Slot
}
export interface LayoutDraft {
  version: number
  base: LayoutRow[]
  rows: LayoutRow[]
}
export type Variant = 'mine' | 'current'
type Comparison = 'same' | 'current' | 'mine' | 'conflict' | 'hidden'
export interface VariantRow {
  key: string
  kind: Comparison
  mine?: LayoutRow
  current?: LayoutRow
}

export function layoutDraft(panel: Dashboard): LayoutDraft {
  const rows = widgetLayout(panel.widgets).map((slot, i) => ({ key: panel.widgets[i]!.id, slot }))
  return { version: panel.version, base: rows, rows }
}

export function widgetsToSave(draft: LayoutDraft) {
  const existing = new Set(draft.base.map((row) => row.key))
  return draft.rows.map(({ key, slot }) =>
    'restricted' in slot || !existing.has(key) ? slot : { ...slot, existing_id: key },
  )
}

export function draftSources(draft: LayoutDraft): LayoutReview {
  const sources: LayoutReview['sources'] = []
  for (const { slot } of draft.rows) {
    if ('restricted' in slot) continue
    const { source_type, source_id, filter_jql } = slot
    sources.push({ source_type, source_id, ...(filter_jql ? { filter_jql } : {}) })
  }
  return { sources }
}

// The server can encode optional fields differently and the form can reorder
// keys. Compare persisted values, including the order of the two matrix axes.
function signature({ slot }: LayoutRow) {
  if ('restricted' in slot) return JSON.stringify([slot.id, slot.width, slot.height])
  return JSON.stringify([
    slot.title,
    slot.type,
    slot.source_type,
    slot.source_id,
    slot.metric,
    slot.group_fields,
    slot.period,
    slot.days,
    slot.filter_jql || '',
    !!slot.overdue,
    slot.width,
    slot.height,
  ])
}
function same(first?: LayoutRow, second?: LayoutRow) {
  if (!first || !second) return first === second
  return first.key === second.key && signature(first) === signature(second)
}
export function layoutChanged(draft: LayoutDraft) {
  return draft.base.length !== draft.rows.length || draft.rows.some((row, i) => !same(row, draft.base[i]))
}

function byKey(rows: LayoutRow[]) {
  return new Map(rows.map((row) => [row.key, row]))
}

// Start with one editor's order and insert new rows from the other side next
// to their following neighbour. Never infer identity from a title or index.
function extendOrder(primary: string[], secondary: string[]) {
  const result = primary.slice()
  let next = result.length
  for (const key of [...secondary].reverse()) {
    const at = result.indexOf(key)
    if (at === -1) result.splice(next, 0, key)
    else next = at
  }
  return result
}

export function compareLayout(draft: LayoutDraft, review: ReviewedLayout) {
  const latest = layoutDraft(review.current)
  const base = byKey(draft.base)
  const mine = byKey(draft.rows)
  const current = byKey(latest.rows)
  const mineOrder = Array.from(mine.keys())
  const currentOrder = Array.from(current.keys())
  const shared = (keys: string[]) =>
    keys.filter((k) => base.has(k) && mine.has(k) && current.has(k)).join(',')
  const first = shared(Array.from(base.keys()))
  const local = shared(mineOrder)
  const server = shared(currentOrder)
  const orderChanged = local !== server
  const orderConflict = orderChanged && first !== server && first !== local
  const preferredOrder: Variant = first === server && orderChanged ? 'mine' : 'current'
  const rows: VariantRow[] = []
  let index = 0
  const denied = new Set<string>()
  for (const row of draft.rows) {
    if (!('restricted' in row.slot) && review.allowed[index++] !== true) denied.add(row.key)
  }
  // Keep only the freshly authorised side if an old source is no longer
  // visible. In particular, a removed slot must not revive a private filter.
  for (const key of extendOrder(currentOrder, mineOrder)) {
    const a = base.get(key)
    const b = mine.get(key)
    const c = current.get(key)
    if (denied.has(key) || (b && 'restricted' in b.slot) || (c && 'restricted' in c.slot)) {
      rows.push({ key, kind: 'hidden', current: c })
      continue
    }
    const kind: Comparison = same(b, c) ? 'same' : same(a, b) ? 'current' : same(a, c) ? 'mine' : 'conflict'
    rows.push({ key, kind, mine: b, current: c })
  }
  return {
    latest,
    rows,
    orderChanged,
    orderConflict,
    preferredOrder,
    order: { mine: extendOrder(mineOrder, currentOrder), current: extendOrder(currentOrder, mineOrder) },
  }
}
export type LayoutComparison = ReturnType<typeof compareLayout>

export function revisedLayout(
  comparison: LayoutComparison,
  choices: Partial<Record<string, Variant>> = {},
  order: Variant = comparison.preferredOrder,
): LayoutDraft {
  const selected = new Map<string, LayoutRow>()
  for (const pair of comparison.rows) {
    const variant =
      pair.kind === 'mine'
        ? (choices[pair.key] ?? 'mine')
        : pair.kind === 'conflict'
          ? (choices[pair.key] ?? 'current')
          : 'current'
    const row = pair[variant]
    if (row) selected.set(row.key, row)
  }
  const rows = comparison.order[order].flatMap((key) => selected.get(key) ?? [])
  return { ...comparison.latest, rows }
}
