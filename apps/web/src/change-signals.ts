import type { ChangeSignal } from './read-models.js'

export const signalNames = [
  'issue.created', 'issue.updated', 'comment.changed', 'notification.created', 'notification.updated',
  'board.updated', 'release.updated', 'filter.updated', 'digest.created', 'project.updated', 'access_changed', 'resync_required',
] as const

export function readSignal(name: string, value: string): ChangeSignal {
  const type = name === 'message' ? undefined : name
  try {
    const payload: unknown = JSON.parse(value)
    if (payload && typeof payload === 'object') {
      const kind = type ?? ('type' in payload && typeof payload.type === 'string' ? payload.type : undefined)
      if (kind === 'access_changed' && 'version' in payload && typeof payload.version === 'number' &&
          Number.isSafeInteger(payload.version) && payload.version > 0) return { type: kind, version: payload.version }
      if (kind) return { type: kind }
    }
  } catch { /* an unrecognized event still requires a refresh */ }
  return { type: type ?? 'resync_required' }
}

export function affectedResources(type: string): string[] {
  if (type.startsWith('digest.')) return ['/filter-digests', '/filters']
  if (type.startsWith('filter.')) return ['/views/', '/filters', '/filter-digests', '/boards/', '/sprints/', '/home']
  if (type.startsWith('sprint.')) return ['/views/', '/sprints/', '/boards/']
  if (type.startsWith('release.')) return ['/views/', '/releases/', '/projects/', '/issues/', '/boards/']
  if (type.startsWith('issue.')) return ['/ideas/', '/portfolio/', '/scenarios/', '/service/queues', '/service/requests', '/views/', '/issues/', '/filter-digests', '/releases/', '/search', '/boards/', '/sprints/', '/home', '/notifications']
  if (type.startsWith('notification.')) return ['/notifications']
  if (type.startsWith('comment.')) return ['/service/queues', '/service/requests', '/issues/', '/notifications', '/home']
  if (type.startsWith('board.')) return ['/boards/', '/sprints/', '/projects/', '/home']
  if (type.startsWith('project.')) return ['/projects', '/home', '/boards/', '/sprints/']
  return []
}
