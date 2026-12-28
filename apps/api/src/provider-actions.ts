import { providerManifest } from '../../../packages/adapters/src/provider-adapters.js'
import { integrationVault } from '../../../packages/adapters/src/integration-security.js'
import type {
  MappingInput,
  LinkInput,
  ChatRequestQuery,
  ChatNotify,
  ChatConfirm,
} from '../../../packages/contracts/src/provider-actions.js'
import type { IntegrationQuery } from '../../../packages/domain/src/integrations.js'
import {
  listServices,
  listMappings,
  mapUser,
  removeMapping,
} from '../../../packages/domain/src/provider-access.js'
import {
  listExternalLinks,
  linkPage,
  authorizePage,
  unlinkExternal,
} from '../../../packages/domain/src/provider-links.js'
import {
  listProposals,
  authorizeProposal,
  confirmProposal,
  notifyChat,
} from '../../../packages/domain/src/chat.js'
import type { Routes } from './http.js'

export function registerProviderActions(routes: Routes) {
  const vault = integrationVault(routes.services.config)
  routes.tenant('provider.manifests', async () => ({ providers: providerManifest() }))
  routes.tenant('serviceOption.list', ({ tx, actor, params, query, secret }) =>
    listServices(tx, actor, vault, secret, params.id!, query as IntegrationQuery),
  )
  routes.tenant('mapping.list', ({ tx, actor, params, query, secret }) =>
    listMappings(tx, actor, secret, params.id!, query as IntegrationQuery),
  )
  routes.tenant('mapping.create', ({ tx, actor, params, body }) =>
    mapUser(tx, actor, params.id!, body as MappingInput),
  )
  routes.tenant('mapping.remove', ({ tx, actor, params, version }) =>
    removeMapping(tx, actor, params.id!, params.mapping_id!, version),
  )
  routes.tenant('integrationLink.list', ({ tx, actor, params, query, secret }) =>
    listExternalLinks(tx, actor, secret, params.id!, query as IntegrationQuery),
  )
  routes.tenant(
    'integrationLink.create',
    ({ tx, actor, params, body }) => linkPage(tx, actor, params.id!, body as LinkInput),
    ({ tx, actor, params, body }) => authorizePage(tx, actor, params.id!, (body as LinkInput).connection_id),
  )
  routes.tenant('integrationLink.remove', ({ tx, actor, params, version }) =>
    unlinkExternal(tx, actor, params.id!, params.link_id!, version),
  )
  routes.tenant('chat.requests', ({ tx, actor, secret, query }) =>
    listProposals(tx, actor, secret, query as ChatRequestQuery),
  )
  routes.tenant(
    'chat.confirm',
    ({ tx, actor, params, body, version }) =>
      confirmProposal(tx, actor, params.id!, body as ChatConfirm, version),
    ({ tx, actor, params, body }) =>
      authorizeProposal(tx, actor, params.id!, (body as ChatConfirm).project_id),
  )
  routes.tenant('chat.notify', ({ tx, actor, params, body }) =>
    notifyChat(tx, actor, vault, params.id!, body as ChatNotify),
  )
}
