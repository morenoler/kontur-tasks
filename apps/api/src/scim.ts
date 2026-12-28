import type { FastifyReply, FastifyRequest } from 'fastify'
import { id, toFastifyPath, successStatus, type Operation } from '../../../packages/contracts/src/catalog.js'
import {
  scimOperations,
  scimContent,
  scimQuery,
  serviceProvider,
  uri,
  type DirectoryKind,
} from '../../../packages/contracts/src/scim.js'
import type { DirectoryScope } from '../../../packages/contracts/src/federation.js'
import { lookupRealm, managedEmail } from '../../../packages/adapters/src/federation.js'
import { inDirectory } from '../../../packages/domain/src/directory-tokens.js'
import { readScim, ScimProblem } from '../../../packages/domain/src/scim-model.js'
import { groupById, listDirectory, personById } from '../../../packages/domain/src/scim-read.js'
import { writeGroup, writePerson, type Change } from '../../../packages/domain/src/scim-write.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { safeError } from './errors.js'
import type { Routes } from './http.js'

export function directoryError(raw: unknown, req: FastifyRequest, reply: FastifyReply) {
  const problem = safeError(raw)
  const status = problem.status === 422 ? 400 : problem.status
  if (status === 401) reply.header('WWW-Authenticate', 'Bearer realm="SCIM"')
  if (status === 429 || status === 503) reply.header('Retry-After', problem.retry ?? 3)
  const scimType =
    raw instanceof ScimProblem
      ? raw.scimType
      : problem.code === 'VALIDATION_ERROR'
        ? 'invalidValue'
        : raw instanceof Error && 'code' in raw && raw.code === '23505'
          ? 'uniqueness'
          : undefined
  return reply
    .code(status)
    .type(scimContent)
    .send({
      schemas: [uri.error],
      status: String(status),
      scimType,
      detail: problem.toResponse(req.id, true).message,
    })
}
function resource(raw: string | undefined) {
  const parsed = id.safeParse(raw)
  if (!parsed.success) throw new Problem('NOT_FOUND')
  return parsed.data.toLowerCase()
}
async function handle(routes: Routes, op: Operation, req: FastifyRequest, reply: FastifyReply) {
  const { config, db } = routes.services
  if (req.headers.cookie || req.headers.origin) throw new Problem('FORBIDDEN')
  const params = req.params as Record<string, string>
  const tenant_id = resource(params.tenant_id)
  const target = op.path.includes('{id}') ? resource(params.id) : undefined
  const kind = op.id.split('.')[1] as DirectoryKind | 'config'
  const read = op.method === 'GET'
  const scope: DirectoryScope | undefined =
    kind === 'config' ? undefined : `${kind}.${read ? 'read' : 'write'}`
  const base = config.WEB_ORIGIN + '/api/v1/tenants/' + tenant_id + '/scim/v2'
  const result = await inDirectory(
    db,
    tenant_id,
    req.id,
    req.headers.authorization,
    scope,
    async (tx, ctx, tokenId) => {
      const realm = lookupRealm(config, tenant_id)
      if (kind === 'config') return serviceProvider
      if (read) {
        if (!target) return listDirectory(tx, kind, base, readScim(scimQuery, req.query))
        const one = kind === 'users' ? await personById(tx, target, base) : await groupById(tx, target, base)
        return one.data
      }
      const change: Change = {
        method: op.method as Change['method'],
        id: target,
        body: req.body,
        base,
        tokenId,
        stamp: req.headers['if-match'],
      }
      return kind === 'users'
        ? writePerson(tx, ctx, change, (email) => managedEmail(realm, email))
        : writeGroup(tx, ctx, change)
    },
  )
  const status = successStatus(op)
  if (status === 204) return reply.code(204).send()
  const parsed = op.response!.safeParse(result)
  if (!parsed.success) throw new Problem('INTERNAL_ERROR')
  if (result && 'meta' in result && result.meta) {
    reply.header('ETag', result.meta.version)
    reply.header('Location', result.meta.location)
  }
  return reply.code(status).type(scimContent).send(parsed.data)
}

export function registerScim(routes: Routes) {
  routes.router.addContentTypeParser(
    scimContent,
    { parseAs: 'string' },
    routes.router.getDefaultJsonParser('error', 'error'),
  )
  for (const operation of scimOperations) {
    routes.installed.add(operation.id)
    routes.router.route({
      method: operation.method,
      url: toFastifyPath(operation),
      config: { operationId: operation.id },
      handler: (req, reply) => handle(routes, operation, req, reply),
    })
  }
}
