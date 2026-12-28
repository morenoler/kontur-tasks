import { z } from 'zod'

export function isLoopback(host: string) {
  return ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host.toLowerCase())
}
const port = z.coerce.number().int().min(1).max(65535)
const host = z.string().regex(/^[a-zA-Z0-9.:[\]-]+$/)
const urlOrigin = z.url({ protocol: /^https?$/ }).refine((value) => new URL(value).origin === value)
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'staging', 'production']),
  API_HOST: host,
  API_PORT: port,
  WEB_ORIGIN: urlOrigin,
  SESSION_SECRET: z.string().min(48),
  METRICS_TOKEN: z.string().min(32),
  IDENTITY_REALMS: z
    .string()
    .max(512 * 1024)
    .optional(),
  INTEGRATION_MASTER_KEY: z.string().min(48).optional(),
  INTEGRATION_ALLOWED_HOSTS: z.string().max(8192).default(''),
  AI_OLLAMA_URL: urlOrigin.optional(),
  AI_OLLAMA_MODELS: z.string().min(1).max(4096).optional(),
  AI_OLLAMA_TOKEN: z
    .string()
    .regex(/^[!-~]{1,4096}$/)
    .optional(),
  DEMO_ENABLED: z.enum(['true', 'false']).default('false'),
  SANDBOX_ENABLED: z.enum(['true', 'false']).default('false'),
  RELEASE_CHANNEL: z.enum(['stable', 'preview']).default('stable'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }).refine((v) => {
    const url = new URL(v)
    return Boolean(
      url.hostname &&
      url.username &&
      url.password &&
      url.pathname.length > 1 &&
      !url.searchParams.has('options'),
    )
  }),
  VAPID_PUBLIC_KEY: z
    .string()
    .regex(/^B[A-Za-z0-9_-]{86}$/)
    .optional(),
  VAPID_PRIVATE_KEY: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  MAIL_MODE: z.enum(['file', 'smtp']).default('smtp'),
  SMTP_HOST: host,
  SMTP_PORT: port,
  MAIL_FROM: z.email(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  CLAMAV_HOST: z.string().trim().min(1).max(255).default('127.0.0.1'),
  CLAMAV_PORT: port.default(3310),
  S3_ENDPOINT: urlOrigin,
  S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  S3_ACCESS_KEY: z.string().min(3),
  S3_SECRET_KEY: z.string().min(16),
})
export type Config = ReturnType<typeof readConfig>
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const result = schema.safeParse(env)
  if (!result.success)
    throw new Error(
      'Invalid settings: ' + [...new Set(result.error.issues.map((i) => i.path.join('.')))].join(', '),
    )
  const config = result.data
  const local = ['development', 'test'].includes(config.NODE_ENV)
  const demo = config.DEMO_ENABLED === 'true'
  const sandbox = config.SANDBOX_ENABLED === 'true'
  if (config.AI_OLLAMA_URL || config.AI_OLLAMA_MODELS || config.AI_OLLAMA_TOKEN) {
    const models = config.AI_OLLAMA_MODELS?.split(',').map((s) => s.trim()) ?? []
    if (
      !config.AI_OLLAMA_URL ||
      !models.length ||
      models.length > 64 ||
      models.some((m) => !/^([a-zA-Z0-9][a-zA-Z0-9:._/-]{0,119})$/.test(m)) ||
      new Set(models).size !== models.length
    )
      throw new Error('Invalid AI model catalogue')
    const url = new URL(config.AI_OLLAMA_URL)
    const loopback = local && isLoopback(url.hostname)
    if (
      sandbox ||
      (config.NODE_ENV === 'test' && !loopback) ||
      (!loopback && (url.protocol !== 'https:' || !config.AI_OLLAMA_TOKEN))
    )
      throw new Error('Invalid AI provider settings')
  }
  if (sandbox) {
    if (
      config.IDENTITY_REALMS !== undefined ||
      config.INTEGRATION_MASTER_KEY ||
      config.INTEGRATION_ALLOWED_HOSTS ||
      config.VAPID_PRIVATE_KEY ||
      config.VAPID_PUBLIC_KEY ||
      config.SMTP_USER ||
      config.SMTP_PASSWORD ||
      config.MAIL_MODE !== 'file'
    )
      throw new Error('В песочнице запрещены внешние подключения и SMTP')
    const host = new URL(config.WEB_ORIGIN).hostname,
      database = new URL(config.DATABASE_URL),
      objects = new URL(config.S3_ENDPOINT)
    if (
      !local ||
      (host !== config.RELEASE_CHANNEL + '.localhost' && !(config.NODE_ENV === 'test' && isLoopback(host))) ||
      (!isLoopback(database.hostname) && database.hostname !== 'db') ||
      (!isLoopback(objects.hostname) && objects.hostname !== 'objects') ||
      (!isLoopback(config.CLAMAV_HOST) && config.CLAMAV_HOST !== 'antivirus') ||
      (config.NODE_ENV !== 'test' &&
        (!database.pathname.endsWith('_sandbox') || !config.S3_BUCKET.startsWith('sandbox-')))
    )
      throw new Error('Песочница требует изолированных локальных данных')
  }
  if (Boolean(config.VAPID_PRIVATE_KEY) !== Boolean(config.VAPID_PUBLIC_KEY))
    throw new Error('Set both VAPID keys')
  if (Boolean(config.SMTP_USER) !== Boolean(config.SMTP_PASSWORD))
    throw new Error('Set both SMTP credentials')
  if (
    !local &&
    (config.MAIL_MODE === 'file' ||
      !config.WEB_ORIGIN.startsWith('https://') ||
      !config.S3_ENDPOINT.startsWith('https://'))
  )
    throw new Error('HTTPS and SMTP are required outside a local profile')
  if (
    demo &&
    !(
      local &&
      isLoopback(config.API_HOST) &&
      isLoopback(new URL(config.WEB_ORIGIN).hostname) &&
      isLoopback(new URL(config.DATABASE_URL).hostname)
    )
  )
    throw new Error('Demo requires an isolated local host')
  if (config.NODE_ENV === 'test' && !new URL(config.DATABASE_URL).pathname.endsWith('_test'))
    throw new Error('Test profile requires an isolated test database')
  if (new URL(config.DATABASE_URL).username === 'postgres')
    throw new Error('Do not start services as the database administrator')
  return { ...config, local, demo, sandbox }
}

export function acceptsOrigin(config: Config, origin: string | undefined) {
  if (!origin || origin === 'null') return false
  if (origin === config.WEB_ORIGIN) return true
  if (!config.local || config.sandbox) return false
  const target = new URL(config.WEB_ORIGIN)
  return (
    isLoopback(target.hostname) &&
    ['127.0.0.1', 'localhost', '[::1]'].some((host) => {
      target.hostname = host
      return target.origin === origin
    })
  )
}
