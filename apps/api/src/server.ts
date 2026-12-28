import 'reflect-metadata'
import { directoryError } from './scim.js'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import type { FastifyInstance } from 'fastify'
import cookie from '@fastify/cookie'
import helmet from '@fastify/helmet'
import serveStatic from '@fastify/static'
import { createDb, isDbReady, type Db } from '../../../packages/db/src/index.js'
import { readConfig, acceptsOrigin, type Config } from '../../../packages/adapters/src/config.js'
import { Telemetry } from '../../../packages/adapters/src/observability.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { safeError } from './errors.js'
import { getOperation } from '../../../packages/contracts/src/catalog.js'
import { acceptsPersonalToken } from '../../../packages/contracts/src/integration-auth.js'
import { prepareForm } from './form-gate.js'
import { registerRoutes } from './routes.js'

@Module({})
class ApplicationModule {}

export type ServerOptions = {
  oidcFetch?: (input: string, init: RequestInit) => Promise<Response>
  config?: Config
  db?: Db
  telemetry?: Telemetry
  staticRoot?: string | false
}
export async function createServer(opts: ServerOptions = {}) {
  const config = opts.config ?? readConfig()
  const db = opts.db ?? createDb(config.DATABASE_URL)
  const telemetry = opts.telemetry ?? new Telemetry()
  const adapter = new FastifyAdapter({
    logger: false,
    bodyLimit: 1024 * 1024,
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    forceCloseConnections: true,
  })
  const app = await NestFactory.create<NestFastifyApplication>(ApplicationModule, adapter, {
    logger: false,
    abortOnError: false,
    bodyParser: false,
  })
  const server = adapter.getInstance() as FastifyInstance
  if (!opts.db)
    server.addHook('onClose', async () => {
      await db.destroy()
    })
  await server.register(cookie)
  await server.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"],
        'object-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'upgrade-insecure-requests': config.local ? null : [],
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: !config.local,
  })
  server.register(async (router) => {
    router.addHook('onRequest', async (req, reply) => {
      reply.header('X-Request-Id', req.id).header('Cache-Control', 'private, no-store')
      await prepareForm(req, { db, config, telemetry })
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !acceptsOrigin(config, req.headers.origin)) {
        const operation = req.routeOptions.config.operationId
        const direct =
          !req.headers.origin &&
          !req.headers.cookie &&
          operation &&
          (operation === 'hook.receive' ||
            operation === 'service.channelReceive' ||
            operation === 'ops.alerts' ||
            (req.headers.authorization &&
              (operation.startsWith('scim.') || acceptsPersonalToken(getOperation(operation)))))
        if (!direct) throw new Problem('FORBIDDEN')
      }
    })
    router.addHook('onResponse', async (req, reply) => {
      const operation =
        (req.routeOptions.config as { operationId?: string })?.operationId ??
        req.method + ' ' + (req.routeOptions.url ?? '/unknown')
      telemetry.request({
        operation,
        status: reply.statusCode,
        durationMs: reply.elapsedTime,
        traceId: req.id,
        correlationId: req.id,
      })
    })
    router.setErrorHandler(async (raw, req, reply) => {
      if (req.routeOptions.config.operationId?.startsWith('scim.')) return directoryError(raw, req, reply)
      const problem = safeError(raw)
      const en = /^en\b/i.test(req.headers['accept-language'] ?? '')
      if (problem.retry || [429, 503].includes(problem.status))
        reply.header('Retry-After', problem.retry ?? 3)
      return reply.code(problem.status).send(problem.toResponse(req.id, en))
    })
    router.get('/health/live', async () => ({ status: 'live' }))
    router.get('/health/ready', async () => {
      if (!(await isDbReady(db))) throw new Problem('DEPENDENCY_UNAVAILABLE', undefined, 3)
      return { status: 'ready' }
    })
    router.get('/metrics', async (req, reply) => {
      const expected = Buffer.from('Bearer ' + config.METRICS_TOKEN)
      const value = Buffer.from(req.headers.authorization ?? '')
      if (value.length !== expected.length || !timingSafeEqual(value, expected))
        throw new Problem('NOT_FOUND')
      return reply.type('text/plain; version=0.0.4; charset=utf-8').send(await telemetry.metrics(db))
    })
    await registerRoutes(router, { config, db, telemetry, oidcFetch: opts.oidcFetch })
    const root = opts.staticRoot ?? resolve('dist/web')
    const serve = root && existsSync(resolve(root, 'index.html'))
    if (root && serve) {
      await router.register(serveStatic, {
        root,
        wildcard: false,
        cacheControl: false,
        setHeaders(response, path) {
          // The sandboxed built-in panel has an opaque origin. Its two
          // static assets contain no credentials or tenant information.
          if (/[\\/]blockers\.(?:js|css)$/.test(path)) {
            response.header('Cross-Origin-Resource-Policy', 'cross-origin')
          }
          if (/[\\/]blockers\.html$/.test(path)) {
            response.header('X-Frame-Options', 'SAMEORIGIN')
            response.header(
              'Content-Security-Policy',
              "default-src 'none'; script-src 'self'; style-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
            )
          }
        },
      })
    }
    router.all('/*', async (req, reply) => {
      if (
        serve &&
        req.method === 'GET' &&
        /^(?:\/(?:login|reset|invite|auth\/oidc\/callback)?|\/forms\/[\da-f-]{36}\/[\da-f-]{36}|\/t\/[\w-]+(?:\/.*)?)$/i.test(
          req.url.split('?')[0]!,
        )
      )
        return reply.sendFile('index.html')
      throw new Problem('NOT_FOUND')
    })
  })
  await app.init()
  await server.ready()
  return { app, server, db, config }
}
