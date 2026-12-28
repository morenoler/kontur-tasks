import type { Operation } from './base.js'

// Deliberate opt-in. Newly registered administrative operations, identity,
// credentials and bearer minting are never delegated to existing tokens.
const families = new Set([
  'issue',
  'comment',
  'worklog',
  'approval',
  'component',
  'sprint',
  'board',
  'release',
  'report',
  'attachment',
  'view',
  'filter',
  'search',
])
const individual = new Set([
  'project.get',
  'project.byKey',
  'project.list',
  'project.configuration',
  'organization.members',
  'notification.list',
  'notification.read',
  'home.get',
  'dev.ingest',
  'dev.objects',
  'dev.metrics',
  'extension.command',
  'opsChange.gate',
  'asset.snapshot',
  'opsChange.start',
  'opsChange.result',
])
export function acceptsPersonalToken(op: Operation) {
  return (
    op.path.includes('{tenant_id}') &&
    ['organization', 'project', 'issue'].includes(op.scope) &&
    (families.has(op.id.split('.')[0]!) || individual.has(op.id))
  )
}
export function personalScope(op: Operation) {
  if (op.id === 'asset.snapshot') return 'assets'
  if (op.id === 'opsChange.start' || op.id === 'opsChange.result') return 'deploy'
  return op.method === 'GET' || op.read ? 'read' : 'write'
}
