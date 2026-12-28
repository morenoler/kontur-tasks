import type * as O from '../../../packages/contracts/src/ops-incidents.js'
import { id, toFastifyPath, getOperation } from '../../../packages/contracts/src/catalog.js'
import { integrationVault, validateSignature } from '../../../packages/adapters/src/integration-security.js'
import { withTenant } from '../../../packages/db/src/index.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import {
  issueSource,
  alertSources,
  accessSource,
  revokeSource,
} from '../../../packages/domain/src/ops-sources.js'
import { alertGroupAccess, openIncident, receiveAlert } from '../../../packages/domain/src/ops-alerts.js'
import { opsWorkspace, problemView, incidentView } from '../../../packages/domain/src/ops-incident-read.js'
import { createProblem, editProblem, problemAccess } from '../../../packages/domain/src/ops-problems.js'
import {
  incidentAccess,
  incidentAction,
  advanceIncident,
  linkRequest,
  publishImpact,
  incidentReview,
} from '../../../packages/domain/src/ops-incidents.js'
import { requireOpsService } from '../../../packages/domain/src/ops-services.js'
import { asResult, type Routes, type TenantContext } from './http.js'

const incident = ({ tx, actor, params }: TenantContext) => incidentAccess(tx, actor, params.id!)
const problem = ({ tx, actor, params }: TenantContext) => problemAccess(tx, actor, params.id!)

export function registerOpsIncidents(routes: Routes) {
  const { config, db } = routes.services
  const vault = integrationVault(config)
  routes.tenant('ops.workspace', ({ tx, actor, params, secret, query }) =>
    opsWorkspace(tx, actor, secret, params.id!, query as O.WorkspaceQuery),
  )
  routes.tenant('ops.incident', ({ tx, actor, params }) => incidentView(tx, actor, params.id!))
  routes.tenant('ops.sources', ({ tx, actor, params }) => alertSources(tx, actor, params.id!))
  routes.tenant(
    'ops.issueSource',
    ({ tx, actor, params, body }) =>
      issueSource(tx, actor, vault, params.id!, (body as { name: string }).name),
    ({ tx, actor, params }) => requireOpsService(tx, actor, params.id!, 'manage'),
  )
  routes.tenant(
    'ops.revokeSource',
    ({ tx, actor, params, version }) => revokeSource(tx, actor, params.id!, version!),
    ({ tx, actor, params }) => accessSource(tx, actor, params.id!),
  )
  routes.tenant(
    'ops.open',
    async ({ tx, actor, params, version }) =>
      incidentView(tx, actor, await openIncident(tx, actor, params.id!, version!)),
    ({ tx, actor, params }) => alertGroupAccess(tx, actor, params.id!),
  )
  for (const [operation, command] of [
    ['ops.ack', 'ACK'],
    ['ops.recover', 'RECOVER'],
    ['ops.close', 'CLOSE'],
  ] as const) {
    routes.tenant(
      operation,
      ({ tx, actor, params, version }) => advanceIncident(tx, actor, params.id!, version!, command),
      incident,
    )
  }
  routes.tenant(
    'ops.review',
    ({ tx, actor, params, version, body }) =>
      incidentReview(tx, actor, params.id!, version!, body as O.IncidentReview),
    incident,
  )
  routes.tenant(
    'ops.action',
    ({ tx, actor, params, version, body }) =>
      incidentAction(tx, actor, params.id!, version!, body as O.IncidentActionInput),
    incident,
  )
  routes.tenant(
    'ops.link',
    ({ tx, actor, params, version, body }) =>
      linkRequest(tx, actor, params.id!, version!, (body as { request_id: string }).request_id),
    incident,
  )
  routes.tenant(
    'ops.impact',
    ({ tx, actor, params, version, body }) =>
      publishImpact(tx, actor, params.id!, version!, body as O.IncidentUpdateInput),
    incident,
  )
  routes.tenant('ops.problem', ({ tx, actor, params }) => problemView(tx, actor, params.id!))
  routes.tenant(
    'ops.createProblem',
    ({ tx, actor, body }) => createProblem(tx, actor, body as O.ProblemInput),
    ({ tx, actor, body }) => requireOpsService(tx, actor, (body as O.ProblemInput).service_id, 'respond'),
  )
  routes.tenant(
    'ops.editProblem',
    ({ tx, actor, params, version, body }) =>
      editProblem(tx, actor, params.id!, version!, body as O.ProblemEdit),
    problem,
  )
  routes.tenant(
    'ops.solve',
    ({ tx, actor, params, version }) => editProblem(tx, actor, params.id!, version!),
    problem,
  )
  const inbound = getOperation('ops.alerts')
  routes.installed.add(inbound.id)
  const bodyLimit = 16384
  routes.router.register(async (scope) => {
    scope.removeContentTypeParser('application/json')
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit }, (_req, body, done) =>
      done(null, body),
    )
    scope.route({
      method: 'POST',
      url: toFastifyPath(inbound),
      config: { operationId: inbound.id },
      bodyLimit,
      handler: async (req, reply) => {
        if (config.sandbox) throw new Problem('FEATURE_DISABLED')
        if (req.headers.authorization || req.headers.cookie) throw new Problem('FORBIDDEN')
        const tenant = id.safeParse((req.params as Record<string, string>).tenant_id)
        const source = id.safeParse(req.headers['x-connection-id'])
        if (!tenant.success || !source.success) throw new Problem('UNAUTHENTICATED')
        if (!Buffer.isBuffer(req.body)) throw new Problem('BAD_REQUEST')
        const raw = req.body,
          tenantId = tenant.data.toLowerCase(),
          connection = source.data.toLowerCase()
        const result = await withTenant(db, tenantId, (tx) =>
          receiveAlert(tx, tenantId, connection, req.id, vault, raw, (secret) =>
            validateSignature('CUSTOM', secret, raw, req.headers),
          ),
        )
        return reply.send(asResult(inbound, result).body)
      },
    })
  })
}
