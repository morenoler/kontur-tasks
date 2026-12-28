import { integrationVault, validateSignature } from '../../../packages/adapters/src/integration-security.js'
import { id, toFastifyPath, getOperation } from '../../../packages/contracts/src/catalog.js'
import { maxChannelBytes } from '../../../packages/contracts/src/service-channel-options.js'
import type {
  ChannelInput,
  ChannelEdit,
  MessageQuery,
} from '../../../packages/contracts/src/service-channels.js'
import { withTenant } from '../../../packages/db/src/index.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { requireServiceAdmin } from '../../../packages/domain/src/service-access.js'
import { createPortalRequest, replyPortalRequest } from '../../../packages/domain/src/service-requests.js'
import {
  administerChannel,
  administerMessage,
  customerMessage,
  createChannel,
  editChannel,
  listChannels,
  listMessages,
  pendingMessages,
} from '../../../packages/domain/src/service-channels.js'
import {
  receiveChannel,
  retryMessage,
  type ChannelActions,
} from '../../../packages/domain/src/service-routing.js'
import { asResult, type Routes, type TenantContext } from './http.js'

const authorizeChannel = ({ tx, actor, params }: TenantContext) => administerChannel(tx, actor, params.id!)
export function registerChannels(routes: Routes) {
  const { db, config } = routes.services
  const vault = integrationVault(config)
  const actions: ChannelActions = { create: createPortalRequest, reply: replyPortalRequest }
  routes.tenant('service.channels', ({ tx, actor, secret, params, query }) =>
    listChannels(tx, actor, secret, params.id!, query as MessageQuery),
  )
  routes.tenant(
    'service.channelCreate',
    ({ tx, actor, params, body }) => createChannel(tx, actor, vault, params.id!, body as ChannelInput),
    ({ tx, actor, params }) => requireServiceAdmin(tx, actor, params.id!),
  )
  routes.tenant(
    'service.channelUpdate',
    ({ tx, actor, params, body, version }) =>
      editChannel(tx, actor, vault, params.id!, body as ChannelEdit, version),
    authorizeChannel,
  )
  routes.tenant(
    'service.channelRotate',
    ({ tx, actor, params, version }) => editChannel(tx, actor, vault, params.id!, null, version),
    authorizeChannel,
  )
  routes.tenant('service.messages', ({ tx, actor, params, secret, query }) =>
    listMessages(tx, actor, secret, params.id!, query as MessageQuery),
  )
  routes.tenant(
    'service.messageRetry',
    ({ tx, actor, params, version }) => retryMessage(tx, actor, params.id!, actions, version),
    ({ tx, actor, params }) => administerMessage(tx, actor, params.id!),
  )
  routes.tenant('service.customerMessages', ({ tx, actor, params, secret, query }) =>
    pendingMessages(tx, actor, secret, params.slug!, query as MessageQuery),
  )
  routes.tenant(
    'service.messageConfirm',
    ({ tx, actor, params, version }) => retryMessage(tx, actor, params.id!, actions, version, params.slug!),
    ({ tx, actor, params }) => customerMessage(tx, actor, params.slug!, params.id!),
  )

  // Keep the body byte-exact until authentication and isolate the parser
  // from ordinary service endpoints. The gateway never accepts user tokens.
  const inbound = getOperation('service.channelReceive')
  routes.installed.add(inbound.id)
  routes.router.register(async (scope) => {
    scope.removeContentTypeParser('application/json')
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: maxChannelBytes },
      (_req, body, done) => done(null, body),
    )
    scope.route({
      method: 'POST',
      url: toFastifyPath(inbound),
      config: { operationId: inbound.id },
      bodyLimit: maxChannelBytes,
      handler: async (req, reply) => {
        if (config.sandbox) throw new Problem('FEATURE_DISABLED')
        if (req.headers.authorization || req.headers.cookie) throw new Problem('FORBIDDEN')
        const params = req.params as Record<string, string>
        const tenant = id.safeParse(params.tenant_id),
          channel = id.safeParse(params.id)
        if (!tenant.success || !channel.success) throw new Problem('NOT_FOUND')
        if (!Buffer.isBuffer(req.body)) throw new Problem('BAD_REQUEST')
        const raw = req.body,
          tenantId = tenant.data.toLowerCase(),
          channelId = channel.data.toLowerCase()
        const value = await withTenant(db, tenantId, (tx) =>
          receiveChannel(
            tx,
            tenantId,
            channelId,
            req.id,
            vault,
            raw,
            (secret) => validateSignature('CUSTOM', secret, raw, req.headers),
            actions,
          ),
        )
        const result = asResult(inbound, value)
        return reply.code(result.status).send(result.body)
      },
    })
  })
}
