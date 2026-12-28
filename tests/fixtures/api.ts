import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import type { TestContext } from 'node:test'
import type { FastifyInstance } from 'fastify'
import type { Config } from '../../packages/adapters/src/config.js'
import type { Me } from '../../packages/contracts/src/types.js'
import { temporaryDatabase } from './database.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { createServer } from '../../apps/api/src/server.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import { drainAccountMail } from '../../apps/worker/src/account-mail.js'
import type { Message } from '../../packages/adapters/src/mail.js'
import { api } from '../../packages/contracts/src/catalog.js'
export { smoke }
type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  version?: number
  body?: unknown
  key?: string
  headers?: Record<string, string | undefined>
  ip?: string
  noKey?: boolean
}
export class Browser {
  cookie = ''
  csrf = ''
  me?: Me
  tenant: string = smoke.north
  constructor(
    readonly server: FastifyInstance,
    readonly origin: string,
  ) {}
  async send(path: string, options: Options = {}) {
    const method = options.method ?? 'GET'
    const headers: Record<string, string | undefined> = { origin: this.origin }
    if (this.cookie) headers.cookie = this.cookie
    if (this.csrf) headers['x-csrf-token'] = this.csrf
    if (method !== 'GET' && !options.noKey) headers['idempotency-key'] = options.key ?? randomUUID()
    if (options.version !== undefined) headers['if-match'] = '"' + options.version + '"'
    Object.assign(headers, options.headers)
    for (const key in headers) if (headers[key] === undefined) delete headers[key]
    const url =
      path.startsWith('/api/') || path.startsWith('/health/') ? path : api + '/tenants/' + this.tenant + path
    const response = await this.server.inject({
      method,
      url,
      headers,
      remoteAddress: options.ip ?? '127.0.0.1',
      ...(options.body === undefined
        ? {}
        : {
            payload: Buffer.isBuffer(options.body) ? options.body : JSON.stringify(options.body),
            headers: {
              ...headers,
              'content-type': Buffer.isBuffer(options.body) ? 'application/octet-stream' : 'application/json',
            },
          }),
    })
    const set = response.headers['set-cookie']
    if (typeof set === 'string' && set.includes('kontur_session=')) this.cookie = set.split(';')[0]!
    if (response.statusCode === 200 && (path.startsWith(api + '/auth/') || path === api + '/me')) {
      const me = response.json<Me>()
      if (me.csrf_token) {
        this.me = me
        this.csrf = me.csrf_token
      }
    }
    return response
  }
  async login(email: string, password: string) {
    const res = await this.send(api + '/auth/login', { method: 'POST', body: { email, password } })
    assert.equal(res.statusCode, 200, 'Expected successful login: ' + res.statusCode)
    return this
  }
}
export async function apiFixture(
  t: TestContext,
  options: {
    demo?: boolean
    seed?: boolean
    objects?: boolean
    ai?: Pick<Config, 'AI_OLLAMA_URL' | 'AI_OLLAMA_TOKEN' | 'AI_OLLAMA_MODELS'>
  } = {},
) {
  const cluster = await temporaryDatabase()
  t.after(cluster.close)
  const password = randomBytes(20).toString('base64url')
  if (options.seed !== false) await seedSmoke(cluster.db, cluster.config, password)
  const logs: string[] = []
  const storage = options.objects
    ? await (await import('./objects.js')).temporaryObjects(cluster.config)
    : undefined
  if (storage) t.after(storage.close)
  const config = { ...(storage?.config ?? cluster.config), ...options.ai, demo: options.demo ?? false }
  const { app, server } = await createServer({
    ...cluster,
    config,
    staticRoot: false,
    telemetry: new Telemetry((line) => logs.push(line)),
  })
  t.after(() => app.close())
  const browser = () => new Browser(server, config.WEB_ORIGIN)
  const login = (email = 'anna@north.test') => browser().login(email, password)
  const mail: Message[] = []
  async function mailFor(to: string) {
    await drainAccountMail(cluster.db, config, async (message) => {
      mail.push(message)
    })
    const message = mail.findLast((m) => m.to === to)
    assert.ok(message, 'Expected account email')
    const token = message.text.match(/#token=([\w-]+)/)?.[1]
    assert.ok(token, 'Expected a token in the URL fragment')
    return token
  }
  return { ...cluster, config, server, password, browser, login, logs, mail, mailFor }
}
