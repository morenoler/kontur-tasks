import { holdPersonalToken, personalIdentity } from '../../../packages/domain/src/integration-tokens.js'
import { formGrants } from './form-gate.js'
import { operationFeature } from '../../../packages/contracts/src/features.js'
import type { RuleDraft } from '../../../packages/contracts/src/rules.js'
import { hasFeature, requireFeature } from '../../../packages/domain/src/features.js'
import { audit } from '../../../packages/domain/src/audit.js'
import { consumeLimit } from '../../../packages/domain/src/rate-limits.js'
import { auditFailure } from './audit-failure.js'
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import type { z } from 'zod'
import {
  getOperation,
  hasCommandKey,
  toFastifyPath,
  successStatus,
  id as uuid,
  type Operation,
} from '../../../packages/contracts/src/catalog.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { authenticate, sessionCookie, equal, type SignedIn } from '../../../packages/domain/src/session.js'
import { asMember, requireManager, type Context } from '../../../packages/domain/src/context.js'
import { runCommand, type Result } from '../../../packages/domain/src/commands.js'
import { withTenant, type Tx } from '../../../packages/db/src/index.js'
import type { Services } from './services.js'

export interface HttpContext {
  req: FastifyRequest
  reply: FastifyReply
  session: SignedIn | null
  params: Record<string, string>
  key?: string
  version?: number
  body: unknown
  query: unknown
}
export function requireSession(ctx: HttpContext) {
  if (!ctx.session) throw new Problem('UNAUTHENTICATED')
  return ctx.session
}
export function validate<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  throw new Problem(
    'VALIDATION_ERROR',
    parsed.error.issues
      .flatMap((issue) => {
        const field = issue.path.join('.')
        if (issue.code === 'unrecognized_keys')
          return issue.keys.map((key) => ({
            field: [field, key].filter(Boolean).join('.'),
            code: 'UNKNOWN_FIELD',
          }))
        return [{ field: field || 'body', code: issue.code.toUpperCase() }]
      })
      .slice(0, 40),
  )
}
function header(req: FastifyRequest, name: string) {
  const value = req.headers[name]
  if (typeof value !== 'string' || !value.trim()) throw new Problem('PRECONDITION_REQUIRED')
  return value
}
async function checkModule(tx: Tx, actor: Context, op: Operation, req: FastifyRequest) {
  if (req.headers.authorization) await requireFeature(tx, actor, 'INTEGRATIONS')
  const feature = operationFeature(op.id)
  if (!feature) return
  const exportRequest = req.headers['x-administrative-export'] === '1'
  if (
    exportRequest &&
    op.method === 'GET' &&
    !op.accepted &&
    !['form.link', 'connection.health', 'extension.panels'].includes(op.id)
  ) {
    requireManager(actor)
    await audit(tx, actor, {
      target_type: 'tenant',
      target_id: actor.tenant_id,
      action: 'feature.export',
      changes: { module: feature, operation: op.id },
    })
  } else await requireFeature(tx, actor, feature)
}
async function prepare(
  services: Services,
  op: Operation,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<HttpContext> {
  const { config, db } = services
  const params = req.params as Record<string, string>
  const bearer = req.headers.authorization
  if (bearer && req.cookies[sessionCookie]) throw new Problem('FORBIDDEN')
  const logged = bearer
    ? await personalIdentity(db, op, uuid.safeParse(params.tenant_id).data, bearer)
    : op.scope === 'form'
      ? (formGrants.get(req)?.session ?? null)
      : op.scope === 'public'
        ? null
        : await authenticate(db, req.cookies[sessionCookie], config.SESSION_SECRET)
  if (!logged && !['form', 'public', 'optional_identity'].includes(op.scope))
    throw new Problem('UNAUTHENTICATED')
  if (op.method !== 'GET' && logged && !bearer) {
    const token = req.headers['x-csrf-token']
    if (typeof token !== 'string' || !equal(token, logged.csrf_token)) throw new Problem('FORBIDDEN')
  }
  for (const [name, value] of Object.entries(params)) {
    if (name === 'id' || name.endsWith('_id')) {
      if (!uuid.safeParse(value).success) throw new Problem('NOT_FOUND')
      params[name] = value.toLowerCase()
    }
  }
  if (logged?.identity_org && params.tenant_id && logged.identity_org !== params.tenant_id)
    throw new Problem('NOT_FOUND')
  if (logged && params.tenant_id && op.scope !== 'form') {
    const kind = op.id === 'search.issues' ? 'search' : op.method === 'GET' || op.read ? 'read' : 'write'
    await consumeLimit(db, { tenant_id: params.tenant_id, user_id: logged.user_id, trace_id: req.id }, kind)
    if (['attachment.upload', 'attachment.content', 'releaseNotes.create'].includes(op.id)) {
      await asMember(
        db,
        { tenant_id: params.tenant_id, user_id: logged.user_id, trace_id: req.id },
        (tx, ctx) => checkModule(tx, ctx, op, req),
      )
    }
  }
  if (op.scope === 'form' && params.tenant_id) {
    const tenant_id = params.tenant_id
    const enabled = await withTenant(db, tenant_id, (tx) => hasFeature(tx, { tenant_id }, 'FORMS'))
    if (!enabled) throw new Problem('NOT_FOUND')
  }
  const keyedRead = op.read && op.accepted && req.headers['idempotency-key'] !== undefined
  const key = hasCommandKey(op) || keyedRead ? header(req, 'idempotency-key') : undefined
  if (key && (key.length > 255 || !/^[!-~]+$/.test(key))) throw new Problem('BAD_REQUEST')
  let version: number | undefined
  if (op.match) {
    const match = /^"([1-9][0-9]{0,15})"$/.exec(header(req, 'if-match'))
    if (!match || !Number.isSafeInteger(Number(match[1]))) throw new Problem('BAD_REQUEST')
    version = Number(match[1])
  }
  if (
    !op.request &&
    req.body !== undefined &&
    req.body !== null &&
    (typeof req.body !== 'object' || Array.isArray(req.body) || Object.keys(req.body).length > 0)
  )
    throw new Problem('VALIDATION_ERROR')
  const body = op.requestFormat ? req.body : op.request ? validate(op.request, req.body) : undefined
  if (config.sandbox) {
    if (op.id === 'releaseNotes.create') {
      const request = body as { destination?: unknown; confirmed_preview_id?: string }
      if (request.destination || request.confirmed_preview_id) throw new Problem('FEATURE_DISABLED')
    }
    if (op.id === 'report.query' && (body as { report: string }).report === 'DELIVERY')
      throw new Problem('FEATURE_DISABLED')
    if (op.id === 'rule.create' || op.id === 'rule.update') {
      const rule = body as Partial<RuleDraft>
      if (
        rule.nodes?.some((n) => n.kind === 'http') ||
        rule.trigger?.event === 'webhook.received' ||
        rule.trigger?.event === 'delivery.received'
      )
        throw new Problem('FEATURE_DISABLED')
    }
  }
  const query = op.query ? validate(op.query, req.query) : req.query
  return { req, reply, params, session: logged, body, query, key, version }
}

const collections = new Map<string, string>([
  ['issue.create', 'issues'],
  ['release.create', 'releases'],
  ['component.create', 'components'],
  ['worklog.create', 'worklogs'],
  ['attachment.reserve', 'attachments'],
  ['comment.create', 'comments'],
  ['workflowDraft.create', 'drafts'],
  ['security.create', 'security-levels'],
  ['idea.create', 'ideas'],
  ['feedback.register', 'feedback/sources'],
  ['feedback.import', 'feedback/items'],
  ['feedback.createIdea', 'ideas'],
  ['discovery.createView', 'discovery/views'],
])
function createdLocation(operation: string, tenant: string, path: string, id: string) {
  const collection = collections.get(operation)
  return (collection ? '/api/v1/tenants/' + tenant + '/' + collection : path) + '/' + id
}

export function asResult(op: Operation, value: unknown, location?: string): Result {
  const background = op.accepted && typeof value === 'object' && value !== null && 'job_id' in value
  const status = background ? 202 : successStatus(op)
  const headers: Record<string, string> = {}
  if (location) headers.Location = location
  if (typeof value === 'object' && value && 'version' in value && typeof value.version === 'number')
    headers.ETag = '"' + value.version + '"'
  if (status === 204) return { status }
  const schema = background ? op.accepted : op.response
  if (schema && !op.format) {
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw new Problem('INTERNAL_ERROR')
    value = parsed.data
  }
  return { status, body: value, headers }
}

export interface TenantContext extends HttpContext {
  tx: Tx
  actor: Context
  secret: string
}
export type Authorize = (ctx: TenantContext) => Promise<unknown> | void
export type TenantHandler = (ctx: TenantContext) => Promise<unknown>
export class Routes {
  readonly installed = new Set<string>()
  constructor(
    readonly router: FastifyInstance,
    readonly services: Services,
  ) {}
  add(id: string, handle: (ctx: HttpContext, operation: Operation) => Promise<Result>) {
    const op = getOperation(id)
    this.installed.add(id)
    this.router.route({
      method: op.method,
      url: toFastifyPath(op),
      config: { operationId: id },
      handler: async (req, reply) => {
        let ctx: HttpContext | undefined
        try {
          ctx = await prepare(this.services, op, req, reply)
          const result = await handle(ctx, op)
          if (reply.sent) return
          if (result.headers) reply.headers(result.headers)
          return reply.code(result.status).send(result.body)
        } catch (error) {
          await auditFailure(this.services, op, req, error, ctx?.session)
          throw error
        }
      },
    })
  }
  identity(id: string, handle: (ctx: HttpContext) => Promise<unknown>) {
    this.add(id, async (ctx, op) => asResult(op, await handle(ctx)))
  }
  tenant(
    id: string,
    handle: TenantHandler,
    authorize?: Authorize,
    authorizeResult?: (ctx: TenantContext, value: unknown) => Promise<unknown>,
  ) {
    const { db, config } = this.services
    this.add(id, async (ctx, op) => {
      const { user_id } = requireSession(ctx)
      const tenant_id = ctx.params.tenant_id!
      return asMember(db, { tenant_id, user_id, trace_id: ctx.req.id }, async (tx, actor) => {
        const input = { ...ctx, actor, tx, secret: config.SESSION_SECRET }
        if (ctx.req.headers.authorization) await holdPersonalToken(tx, requireSession(ctx), op)
        if (op.scope === 'administrator') requireManager(actor)
        if (actor.role === 'customer' && op.scope !== 'portal' && op.id !== 'organization.leave')
          throw new Problem('FORBIDDEN')
        await checkModule(tx, actor, op, ctx.req)
        await authorize?.(input)
        const path = ctx.req.url.split('?')[0]!
        const execute = async () => {
          const data = await handle(input)
          const location =
            op.status === 201 && data && typeof data === 'object' && 'id' in data
              ? createdLocation(op.id, tenant_id, path, String(data.id))
              : undefined
          const result = asResult(op, data, location)
          // A read can become a durable job after evaluating the visible
          // selection. Without a key roll back both the job and its snapshot.
          if (op.read && op.accepted && result.status === 202 && !ctx.key)
            throw new Problem('PRECONDITION_REQUIRED')
          return result
        }
        if (!ctx.key) return execute()
        const result = await runCommand(
          tx,
          {
            tenant_id,
            subject_id: user_id,
            method: op.method,
            path,
            key: ctx.key,
            body: op.query ? { body: ctx.body, query: ctx.query } : ctx.body,
            version: ctx.version,
            access_revision: actor.access_revision,
            onlyAccepted: !!op.read && !!op.accepted,
            omitFromReplay:
              op.id === 'token.create' || op.id === 'directory.create'
                ? ['token']
                : [
                      'connection.create',
                      'service.channelCreate',
                      'service.channelRotate',
                      'ops.issueSource',
                    ].includes(op.id)
                  ? ['signing_secret']
                  : undefined,
          },
          execute,
        )
        // A stored result can refer to another resource that became private since the original command.
        await authorizeResult?.(input, result.body)
        return result
      })
    })
  }
}
declare module 'fastify' {
  interface FastifyContextConfig {
    operationId?: string
  }
}
