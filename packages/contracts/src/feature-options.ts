import type { FeatureProfile, ProfileSettings } from './features.js'

export const moduleCodes = [
  'FILES',
  'FORMS',
  'AUTOMATION',
  'INTEGRATIONS',
  'CHANNELS',
  'REPORTS',
  'GOALS',
  'PLANS',
  'SANDBOX',
  'IDENTITY',
  'SERVICE',
  'ASSETS',
  'DISCOVERY',
  'PORTFOLIO',
  'AI',
] as const
export const resources = ['ACTIVE_USERS', 'STORAGE_BYTES', 'JOBS', 'AI_REQUESTS'] as const
export type Feature = (typeof moduleCodes)[number]
export const sandboxBlocked: ReadonlySet<Feature> = new Set(['INTEGRATIONS', 'IDENTITY', 'CHANNELS', 'AI'])
export type Resource = (typeof resources)[number]
export const presets: Record<
  Exclude<FeatureProfile['profile'], 'CUSTOM'>,
  Pick<ProfileSettings, 'limits' | 'modules'>
> = {
  CORE: {
    modules: ['FILES'],
    limits: { ACTIVE_USERS: 10, STORAGE_BYTES: 2 * 1024 ** 3, JOBS: 2, AI_REQUESTS: 0 },
  },
  TEAM: {
    modules: ['FILES', 'FORMS', 'AUTOMATION', 'INTEGRATIONS', 'CHANNELS', 'REPORTS', 'GOALS'],
    limits: { ACTIVE_USERS: 100, STORAGE_BYTES: 100 * 1024 ** 3, JOBS: 10, AI_REQUESTS: 1000 },
  },
  SCALE: {
    modules: [...moduleCodes],
    limits: { ACTIVE_USERS: null, STORAGE_BYTES: null, JOBS: null, AI_REQUESTS: null },
  },
}

const modulesByGroup = new Map<string, Feature>([
  ['attachment', 'FILES'],
  ['form', 'FORMS'],
  ['rule', 'AUTOMATION'],
  ['recurrence', 'AUTOMATION'],
  ['push', 'CHANNELS'],
  ['digest', 'CHANNELS'],
  ['report', 'REPORTS'],
  ['dashboard', 'REPORTS'],
  ['widget', 'REPORTS'],
  ['team', 'GOALS'],
  ['goal', 'GOALS'],
  ['plan', 'PLANS'],
  ['scenario', 'PLANS'],
  ['sandbox', 'SANDBOX'],
  ['oidc', 'IDENTITY'],
  ['directory', 'IDENTITY'],
  ['scim', 'IDENTITY'],
  ['service', 'SERVICE'],
  ['portal', 'SERVICE'],
  ['asset', 'ASSETS'],
  ['assetImport', 'ASSETS'],
  ['ops', 'SERVICE'],
  ['opsService', 'SERVICE'],
  ['opsChange', 'SERVICE'],
  ['idea', 'DISCOVERY'],
  ['discovery', 'DISCOVERY'],
  ['feedback', 'DISCOVERY'],
  ['portfolio', 'PORTFOLIO'],
  ['ai', 'AI'],
])
for (const section of [
  'sheets',
  'serviceOption',
  'mapping',
  'integrationLink',
  'chat',
  'dev',
  'token',
  'connection',
  'webhook',
  'hook',
  'extension',
])
  modulesByGroup.set(section, 'INTEGRATIONS')

export function operationFeature(operation: string): Feature | undefined {
  // Local templates and downloads also work without an external provider.
  if (operation === 'releaseNotes.preview') return 'INTEGRATIONS'
  if (['filter.subscriptions', 'filter.subscribe', 'filter.unsubscribe'].includes(operation))
    return 'CHANNELS'
  return modulesByGroup.get(operation.split('.')[0]!)
}
