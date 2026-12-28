import type { Manifest } from './integrations.js'

export const providers = ['WEBHOOK', 'GITHUB', 'GITLAB', 'SLACK', 'TEAMS', 'CONFLUENCE', 'SHEETS'] as const
export const tokenScopes = ['read', 'write', 'deploy', 'assets'] as const
export const connectionScopes = ['read', 'write', 'send'] as const
export const hookEvents = [
  'issue.created',
  'issue.updated',
  'issue.transitioned',
  'issue.assigned',
  'comment.created',
  'release.published',
  'delivery.received',
] as const

export const blockersManifest: Manifest = {
  id: 'demo.blockers',
  version: '1.0.0',
  provider: 'Kontur',
  api_versions: [1],
  scopes: ['issues.read'],
  points: ['PANEL'],
}

export const blockerReportManifest: Manifest = {
  id: 'demo.blocker-report',
  version: '1.0.0',
  provider: 'Kontur',
  api_versions: [1],
  scopes: ['issues.read', 'webhooks.receive'],
  points: ['COMMAND', 'WEBHOOK'],
}
