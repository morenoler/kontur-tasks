import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { isLoopback } from '../../packages/adapters/src/config.js'
import { sessionCookie } from '../../packages/domain/src/session.js'

// A dedicated member's private project favourite is the sole test write.
// Neither task content nor configuration values belong in the observation.
const settings = z.object({
  AVAILABILITY_ORIGIN: z.url().refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      value === url.origin &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname)))
    )
  }),
  AVAILABILITY_TENANT_ID: z.uuid().toLowerCase(),
  AVAILABILITY_USER_ID: z.uuid().toLowerCase(),
  AVAILABILITY_PROJECT_ID: z.uuid().toLowerCase(),
  AVAILABILITY_EMAIL: z.email(),
  AVAILABILITY_PASSWORD: z.string().min(1).max(4096),
})

export class SettingsError extends Error {}
export function probeSettings(env: NodeJS.ProcessEnv = process.env) {
  const result = settings.safeParse(env)
  if (!result.success)
    throw new SettingsError(
      'Проверьте настройки измерения доступности. Неверные поля — ' +
        [...new Set(result.error.issues.map((e) => e.path.join('.')))].join(', ') +
        '.',
    )
  const {
    AVAILABILITY_ORIGIN: origin,
    AVAILABILITY_TENANT_ID: tenant,
    AVAILABILITY_USER_ID: user,
    AVAILABILITY_PROJECT_ID: project,
    AVAILABILITY_EMAIL: email,
    AVAILABILITY_PASSWORD: password,
  } = result.data
  const target = createHash('sha256')
    .update(JSON.stringify([origin, tenant, user, project]))
    .digest('hex')
  return { origin, tenant, user, project, email, password, target }
}

export type ProbeSettings = ReturnType<typeof probeSettings>
export const stages = ['login', 'read', 'write', 'verify'] as const
const failureReason = z.enum(['network', 'timeout', 'status', 'response', 'identity', 'project', 'mismatch'])
export const targetId = z.string().regex(/^[a-f0-9]{64}$/)
const elapsed = z.int().nonnegative()
const step = z.strictObject({ stage: z.enum(stages), duration_ms: elapsed })
const issue = z.strictObject({
  stage: z.enum(stages),
  reason: failureReason,
  status: z.int().min(100).max(599).nullable(),
})
export const observation = z
  .strictObject({
    target: targetId,
    started_at: z.iso.datetime({ precision: 3 }),
    trace_id: z.uuid(),
    duration_ms: elapsed,
    steps: z.array(step).min(1).max(stages.length),
    error: issue.nullable(),
    logout: z.enum(['ok', 'failed', 'no_session']),
  })
  .refine(
    (item) =>
      item.steps.every((s, i) => s.stage === stages[i]) &&
      (item.error
        ? item.error.stage === item.steps.at(-1)?.stage
        : item.steps.length === stages.length && item.logout !== 'no_session'),
  )
export type Observation = z.infer<typeof observation>
type Stage = (typeof stages)[number]

const identity = z.object({
  user: z.object({ id: z.string() }),
  tenants: z.array(z.object({ id: z.string(), role: z.string() })),
  csrf_token: z.string().min(1),
})
const projectView = z.object({ id: z.string(), favorite: z.boolean(), archived_at: z.string().nullable() })

class Failed extends Error {
  constructor(
    readonly reason: z.infer<typeof failureReason>,
    readonly status: number | null = null,
  ) {
    super('Probe failed')
  }
}
async function send(
  url: string,
  signal: AbortSignal,
  method: string,
  headers: Record<string, string>,
  expected: number,
  body?: string,
) {
  const response = await fetch(url, { method, signal, redirect: 'manual', cache: 'no-store', headers, body })
  if (response.status !== expected) {
    await response.body?.cancel()
    throw new Failed('status', response.status)
  }
  return response
}
async function parse<T>(response: Response, schema: z.ZodType<T>) {
  try {
    return schema.parse(await response.json())
  } catch {
    throw new Failed('response', response.status)
  }
}

export async function checkAvailability(
  config: ProbeSettings,
  startedAt: Date,
  signal = AbortSignal.timeout(45000),
): Promise<Observation> {
  const started = performance.now()
  const trace_id = randomUUID()
  const root = config.origin + '/api/v1'
  const tenant = root + '/tenants/' + config.tenant
  const project = tenant + '/projects/' + config.project
  const steps: Observation['steps'] = []
  let error: Observation['error'] = null
  let logout: Observation['logout'] = 'no_session'
  let session: Record<string, string> | undefined
  let stage: Stage = 'login'
  const common = { origin: config.origin, accept: 'application/json', 'x-correlation-id': trace_id }
  const write = () => ({ ...common, ...session, 'idempotency-key': randomUUID() })
  const time = async <T>(name: Stage, run: () => Promise<T>) => {
    stage = name
    const start = performance.now()
    try {
      return await run()
    } finally {
      steps.push({ stage: name, duration_ms: Math.round(performance.now() - start) })
    }
  }
  try {
    await time('login', async () => {
      const response = await send(
        root + '/auth/login',
        signal,
        'POST',
        { ...write(), 'content-type': 'application/json' },
        200,
        JSON.stringify({ email: config.email, password: config.password }),
      )
      const me = await parse(response, identity)
      const cookie = response.headers
        .getSetCookie()
        .find((c) => c.startsWith(sessionCookie + '='))
        ?.split(';')[0]
      if (!cookie || cookie === sessionCookie + '=') throw new Failed('response')
      session = { cookie, 'x-csrf-token': me.csrf_token }
      const membership = me.tenants.find((t) => t.id === config.tenant)
      if (me.user.id !== config.user || !membership || !['member', 'guest'].includes(membership.role))
        throw new Failed('identity')
    })
    const read = async () => {
      const result = await parse(
        await send(project, signal, 'GET', { ...common, ...session }, 200),
        projectView,
      )
      if (result.id !== config.project || result.archived_at !== null) throw new Failed('project')
      return result.favorite
    }
    const before = await time('read', read)
    await time('write', () =>
      send(tenant + '/favorites/project/' + config.project, signal, before ? 'DELETE' : 'PUT', write(), 204),
    )
    await time('verify', async () => {
      if ((await read()) === before) throw new Failed('mismatch')
    })
  } catch (err) {
    error = {
      stage,
      reason: signal.aborted ? 'timeout' : err instanceof Failed ? err.reason : 'network',
      status: err instanceof Failed ? err.status : null,
    }
  } finally {
    if (session) {
      try {
        await send(root + '/auth/logout', AbortSignal.timeout(5000), 'POST', write(), 204)
        logout = 'ok'
      } catch {
        logout = 'failed'
      }
    }
  }
  return observation.parse({
    target: config.target,
    started_at: startedAt.toISOString(),
    trace_id,
    duration_ms: Math.round(performance.now() - started),
    steps,
    error,
    logout,
  })
}
