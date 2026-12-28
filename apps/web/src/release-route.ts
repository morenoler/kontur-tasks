import type { ReleaseSnapshot, ReleaseWarning } from '../../../packages/contracts/src/releases.js'

export type ReleaseTab = 'FIX' | 'AFFECTS' | 'snapshot'
const idPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

export function releaseLocation(params: URLSearchParams) {
  const value = params.get('release_id')
  const archived = params.get('archived')
  const tab = params.get('tab')
  const ambiguous = ['tab', 'archived', 'release_id'].some((k) => params.getAll(k).length > 1)
  const invalid =
    ambiguous ||
    (value !== null && !idPattern.test(value)) ||
    (tab !== null && (!value || !['fix', 'affects', 'snapshot'].includes(tab))) ||
    (archived !== null && archived !== 'true' && archived !== 'false')
  const selected: ReleaseTab = tab === 'snapshot' ? 'snapshot' : tab === 'affects' ? 'AFFECTS' : 'FIX'
  return {
    invalid,
    archived: !invalid && archived === 'true',
    id: invalid ? undefined : value?.toLowerCase(),
    tab: selected,
  }
}
export function releaseParams(id?: string, archived = false, tab: ReleaseTab = 'FIX') {
  const params = new URLSearchParams()
  if (archived) params.set('archived', 'true')
  if (id) {
    params.set('release_id', id)
    if (tab !== 'FIX') params.set('tab', tab.toLowerCase())
  }
  return params
}

// Warnings and items are filtered on the server using current access.
// Never infer an original total from live issue lists or release progress.
export function snapshotTotals(snapshot: Pick<ReleaseSnapshot, 'warnings' | 'items'>) {
  const byType = new Map<ReleaseWarning['kind'], number>()
  for (const warning of snapshot.warnings) byType.set(warning.kind, (byType.get(warning.kind) ?? 0) + 1)
  return { byType, visible: snapshot.items.length, open: byType.get('OPEN') ?? 0 }
}
