import { adapters, adapterFor } from '../../../packages/adapters/src/provider-adapters.js'
import { providerConsumer } from '../../../packages/domain/src/provider-events.js'
import { registerProviderActions } from './provider-actions.js'
import { registerDevelopment } from './development.js'
import { id, toFastifyPath, getOperation } from '../../../packages/contracts/src/catalog.js'
import {
  maxHookBytes,
  type TokenInput,
  type ConnectionInput,
  type ExtensionInput,
  type WebhookInput,
} from '../../../packages/contracts/src/integrations.js'
import {
  integrationVault,
  connectionCapabilities,
} from '../../../packages/adapters/src/integration-security.js'
import { listTokens, issueToken, revokeToken } from '../../../packages/domain/src/integration-tokens.js'
import { listConnections, type IntegrationQuery } from '../../../packages/domain/src/integrations.js'
import {
  listHooks,
  createHook,
  revokeHook,
  hookDeliveries,
} from '../../../packages/domain/src/integration-hooks.js'
import {
  listExtensions,
  installExtension,
  revokeExtension,
  extensionPanels,
  extensionCommand,
} from '../../../packages/domain/src/extensions.js'
import { receiveHook } from '../../../packages/domain/src/integration-inbound.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { asResult, type Routes } from './http.js'

export function registerIntegrations(routes: Routes) {
  registerDevelopment(routes)
  registerProviderActions(routes)
  const { db, config } = routes.services
  const vault = integrationVault(config)
  routes.tenant('token.list', ({ tx, actor, query, secret }) =>
    listTokens(tx, actor, secret, query as IntegrationQuery),
  )
  routes.tenant('token.create', ({ tx, actor, body }) => issueToken(tx, actor, body as TokenInput))
  routes.tenant('token.revoke', ({ tx, actor, params, version }) =>
    revokeToken(tx, actor, params.id!, version),
  )
  routes.tenant('connection.list', async ({ tx, actor, query, secret }) => {
    const page = await listConnections(tx, actor, secret, query as IntegrationQuery)
    return { ...page, capabilities: connectionCapabilities(config, page.data) }
  })
  routes.tenant('connection.create', ({ tx, actor, body }) => {
    const input = body as ConnectionInput
    return adapters[input.provider].authorize(tx, actor, vault, input)
  })
  routes.tenant('connection.health', async ({ tx, actor, params }) =>
    (await adapterFor(tx, params.id!)).health(tx, actor, params.id!),
  )
  routes.tenant('connection.revoke', async ({ tx, actor, params, version }) =>
    (await adapterFor(tx, params.id!)).revoke(tx, actor, params.id!, version),
  )
  routes.tenant('webhook.list', ({ tx, actor, query, secret }) =>
    listHooks(tx, actor, secret, query as IntegrationQuery),
  )
  routes.tenant('webhook.create', ({ tx, actor, body }) => createHook(tx, actor, body as WebhookInput, vault))
  routes.tenant('webhook.revoke', ({ tx, actor, params, version }) =>
    revokeHook(tx, actor, params.id!, version),
  )
  routes.tenant('webhook.deliveries', ({ tx, actor, params, query, secret }) =>
    hookDeliveries(tx, actor, secret, params.id!, query as IntegrationQuery),
  )
  routes.tenant('extension.list', ({ tx, actor, query, secret }) =>
    listExtensions(tx, actor, secret, query as IntegrationQuery),
  )
  routes.tenant('extension.install', ({ tx, actor, body }) =>
    installExtension(tx, actor, body as ExtensionInput, vault),
  )
  routes.tenant('extension.revoke', ({ tx, actor, params, version }) =>
    revokeExtension(tx, actor, params.id!, version),
  )
  routes.tenant('extension.command', ({ tx, actor, params, query, secret, session, req }) =>
    extensionCommand(
      tx,
      actor,
      secret,
      params.id!,
      params.extension_id!,
      query as IntegrationQuery,
      req.headers.authorization ? session?.session_id : undefined,
    ),
  )
  routes.tenant('extension.panels', ({ tx, actor, params, query, secret }) =>
    extensionPanels(tx, actor, secret, params.id!, query as IntegrationQuery),
  )

  // Scope the raw buffer parser to the signed endpoint. Ordinary JSON and
  // multipart routes retain Fastify's built-in protections and body formats.
  const hook = getOperation('hook.receive')
  routes.installed.add(hook.id)
  routes.router.register(async (scope) => {
    scope.removeContentTypeParser('application/json')
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: maxHookBytes },
      (_req, body, done) => done(null, body),
    )
    scope.route({
      method: 'POST',
      url: toFastifyPath(hook),
      config: { operationId: hook.id },
      bodyLimit: maxHookBytes,
      handler: async (req, reply) => {
        const connection = id.safeParse((req.params as Record<string, string>).connection_id)
        if (!connection.success) throw new Problem('NOT_FOUND')
        if (!Buffer.isBuffer(req.body)) throw new Problem('BAD_REQUEST')
        const raw = req.body
        const value = await receiveHook(
          db,
          vault,
          connection.data,
          req.id,
          raw,
          (service, keys) => {
            if (service.provider === 'SHEETS' || service.provider === 'CONFLUENCE')
              throw new Problem('FORBIDDEN')
            adapters[service.provider].validate(keys.signing_secret, raw, req.headers)
          },
          providerConsumer((service, event) =>
            adapters[service.provider].consume_event(service, req.headers, event),
          ),
        )
        if ('challenge' in value) return reply.code(200).send(value)
        const result = asResult(hook, value)
        return reply.code(result.status).send(result.body)
      },
    })
  })
}
