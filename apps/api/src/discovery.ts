import type {
  DiscoverySearch,
  DiscoverySettings,
  DiscoveryViewInput,
} from '../../../packages/contracts/src/discovery.js'
import {
  listDiscoveryProjects,
  listDiscoveryMembers,
  requireDiscovery,
} from '../../../packages/domain/src/discovery-access.js'
import { discoverySettings, configureDiscovery } from '../../../packages/domain/src/discovery-settings.js'
import { discoveryViews, authorizeView, saveView } from '../../../packages/domain/src/discovery-views.js'
import type { Routes } from './http.js'

export function registerDiscovery(routes: Routes) {
  routes.tenant('discovery.projects', ({ tx, actor, secret, query }) =>
    listDiscoveryProjects(tx, actor, secret, query as DiscoverySearch),
  )
  routes.tenant('discovery.members', ({ tx, actor, secret, query, params }) =>
    listDiscoveryMembers(tx, actor, secret, params.id!, query as DiscoverySearch),
  )
  routes.tenant('discovery.settings', ({ tx, actor, params }) => discoverySettings(tx, actor, params.id!))
  routes.tenant(
    'discovery.configure',
    ({ tx, actor, params, body, version }) =>
      configureDiscovery(tx, actor, params.id!, body as DiscoverySettings, version),
    ({ tx, actor, params }) => requireDiscovery(tx, actor, params.id!, 'manage'),
  )
  routes.tenant('discovery.views', ({ tx, actor, params, secret, query }) =>
    discoveryViews(tx, actor, secret, params.id!, query as DiscoverySearch),
  )
  routes.tenant(
    'discovery.createView',
    ({ tx, actor, params, body }) => saveView(tx, actor, params.id!, body as DiscoveryViewInput),
    ({ tx, actor, params }) => requireDiscovery(tx, actor, params.id!, 'edit'),
  )
  for (const operation of ['discovery.updateView', 'discovery.deleteView']) {
    routes.tenant(
      operation,
      async ({ tx, actor, params, body, version }) => {
        const project = await authorizeView(tx, actor, params.id!)
        return saveView(
          tx,
          actor,
          project,
          operation === 'discovery.deleteView' ? null : (body as DiscoveryViewInput),
          params.id!,
          version,
        )
      },
      ({ tx, actor, params }) => authorizeView(tx, actor, params.id!),
    )
  }
}
