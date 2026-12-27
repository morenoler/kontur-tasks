import type { ChangeSignal } from './read-models.js'

export const signalNames = [
  'issue.created', 'issue.updated', 'comment.changed', 'notification.created', 'notification.updated',
  'access_changed', 'resync_required',
] as const

export function readSignal(name: string, value: string): ChangeSignal {
  if (name !== 'message') return { type: name }
  try {
    const payload: unknown = JSON.parse(value)
    if (payload && typeof payload === 'object' && 'type' in payload && typeof payload.type === 'string') {
      return { type: payload.type }
    }
  } catch { /* an unrecognized event still requires a refresh */ }
  return { type: 'resync_required' }
}

export function affectedResources(type: string): string[] {
  if (type.startsWith('issue.')) return ['/issues/', '/search', '/boards/', '/home', '/notifications']
  if (type.startsWith('notification.')) return ['/notifications']
  if (type.startsWith('comment.')) return ['/issues/', '/notifications']
  if (type.startsWith('project.')) return ['/projects', '/home', '/boards/']
  return []
}
