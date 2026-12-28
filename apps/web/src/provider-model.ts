import type { DevObject } from '../../../packages/contracts/src/development.js'
import type { ServiceOption } from '../../../packages/contracts/src/provider-actions.js'

export const developmentOrder = [
  'PULL_REQUEST',
  'BUILD',
  'DEPLOYMENT',
  'BRANCH',
  'COMMIT',
  'FEATURE_FLAG',
] as const satisfies readonly DevObject['kind'][]
const states = [
  'SUCCESS',
  'FAILED',
  'RUNNING',
  'OPEN',
  'CLOSED',
  'MERGED',
  'ENABLED',
  'DISABLED',
  'ACTIVE',
  'DELETED',
  'PUSHED',
] as const
export function developmentState(raw: string) {
  return states.find((entry) => entry === raw)
}
export function pageId(raw: string) {
  try {
    const url = new URL(raw)
    if (
      url.protocol !== 'https:' ||
      !url.hostname.endsWith('.atlassian.net') ||
      url.port ||
      url.username ||
      url.password
    )
      return ''
    return url.pathname.match(/^\/wiki\/(?:spaces\/[^/]+\/)?pages\/(\d+)(?:\/|$)/)?.[1] ?? ''
  } catch {
    return ''
  }
}
export function allowedDestination(raw: string) {
  return /^[A-Za-z0-9.:@_-]{1,255}$/.test(raw) && !/^\.+$/.test(raw)
}
export function serviceActions(list: ServiceOption[], permissions: string[]) {
  return {
    pages: permissions.includes('issue.link') ? list.filter((row) => row.can_link) : [],
    chat: permissions.includes('comment.shared') ? list.filter((row) => row.can_notify) : [],
  }
}
