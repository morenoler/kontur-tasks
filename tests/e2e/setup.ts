import { aiRunner } from '../../apps/worker/src/ai.js'
import { browserChat } from '../fixtures/browser-chat.js'
import { processRules } from '../../apps/worker/src/rules.js'
import { randomUUID } from 'node:crypto'
import { asMember } from '../../packages/domain/src/context.js'
import { setLimits } from '../../packages/domain/src/rate-limits.js'
import { deliverDigests } from '../../apps/worker/src/digests.js'
import { drainOnce } from '../../apps/worker/src/delivery.js'
import { processFiles } from '../../apps/worker/src/files.js'
import { temporaryObjects } from '../fixtures/objects.js'
import { privateStore, type ObjectStore } from '../../packages/adapters/src/objects.js'
import { runJobBatch } from '../../apps/worker/src/jobs.js'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from '../../apps/api/src/server.js'
import { drainAccountMail } from '../../apps/worker/src/account-mail.js'
import { Telemetry } from '../../packages/adapters/src/observability.js'
import { seedSmoke, smoke } from '../../packages/db/src/seed.js'
import { temporaryDatabase } from '../fixtures/database.js'

/** One real HTTP service, a private database and a mail sink per test run. */
type Options = {
  files: boolean
  automation: boolean
  identity: boolean
  service: boolean
  assistant: boolean
  examples: boolean
  shop: boolean
}
export async function startM0(staticRoot: string, options: Options) {
  const { files, automation, identity, service, assistant, shop } = options
  const cluster = await temporaryDatabase()
  const config = { ...cluster.config, API_HOST: '127.0.0.1', demo: false, MAIL_MODE: 'file' as const }
  // M3 only creates and revokes an outbound subscription. No transport is started here.
  config.INTEGRATION_ALLOWED_HOSTS = automation ? 'hooks.example.org' : ''
  let server: Awaited<ReturnType<typeof createServer>> | undefined
  let objects: Awaited<ReturnType<typeof temporaryObjects>> | undefined
  let store: ObjectStore | undefined
  let mailbox: string | undefined
  let chat: Awaited<ReturnType<typeof browserChat>> | undefined
  let runAi: ReturnType<typeof aiRunner> | undefined
  let stopping = false
  let mailPump: Promise<void> | undefined
  let mailFailed = false

  async function close() {
    stopping = true
    try {
      await mailPump
      try {
        await server?.app.close()
      } finally {
        await chat?.close()
      }
    } finally {
      try {
        store?.close()
        try {
          await objects?.close()
        } finally {
          await cluster.close()
        }
      } finally {
        if (mailbox) {
          for (const name of await readdir(mailbox)) {
            if (/^[0-9a-f-]{36}\.(json|pending)$/.test(name)) await unlink(join(mailbox, name))
          }
          await rmdir(mailbox)
        }
      }
    }
    if (mailFailed) throw new Error('The local test mail worker stopped unexpectedly')
  }

  async function deliverMail(directory: string) {
    while (!stopping) {
      await drainAccountMail(cluster.db, config, async ({ id, to, text }) => {
        if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Unexpected message ID')
        const link = text.split(/\r?\n/).find((line) => line.startsWith(config.WEB_ORIGIN + '/'))
        if (!link || !/^\/(?:invite|reset)$/.test(new URL(link).pathname))
          throw new Error('Missing local action link')
        const staging = join(directory, id + '.pending')
        await writeFile(staging, JSON.stringify({ to, link }), { flag: 'wx', mode: 0o600 })
        await rename(staging, join(directory, id + '.json'))
      })
      if (!stopping) await drainOnce(cluster.db)
      if (!stopping && automation) await processRules(cluster.db)
      if (!stopping) await runJobBatch(cluster.db, { steps: 20 })
      // Advance only the digest scheduler on this disposable host. This
      // exercises real weekly delivery without waiting for a wall-clock slot.
      if (!stopping && files) await deliverDigests(cluster.db, new Date(Date.now() + 8 * 86400000))
      // Only this disposable test host supplies a deterministic verdict.
      // Transport failures and the ClamD protocol are exercised separately.
      if (!stopping && store) await processFiles(cluster.db, store, async () => 'CLEAN')
      if (!stopping && runAi) await runAi()
      if (!stopping) await delay(150)
    }
  }

  try {
    const password = randomBytes(24).toString('base64url')
    if (files) {
      objects = await temporaryObjects(cluster.config)
      Object.assign(config, {
        S3_ACCESS_KEY: objects.config.S3_ACCESS_KEY,
        S3_SECRET_KEY: objects.config.S3_SECRET_KEY,
        S3_ENDPOINT: objects.config.S3_ENDPOINT,
        S3_BUCKET: objects.config.S3_BUCKET,
      })
      store = privateStore(config)
    }
    if (assistant) {
      chat = await browserChat()
      config.AI_OLLAMA_URL = chat.origin
      config.AI_OLLAMA_MODELS = 'local-model:v1'
      config.AI_OLLAMA_TOKEN = undefined
      runAi = aiRunner(cluster.db, config)
    }
    await seedSmoke(cluster.db, config, password)
    if (options.examples) {
      const { seedExample } = await import('../../packages/db/src/seed-examples.js')
      const { examples } = await import('../../packages/db/src/sample-workspace.js')
      for (const name of examples) await seedExample(cluster.db, config, name, password)
    }
    if (shop) await (await import('../../packages/db/src/seed-issues.js')).seedIssues(cluster.db, config)
    if (service)
      await (await import('../fixtures/service-customers.js')).provisionCustomers(cluster.db, password)
    // A whole suite shares one administrator and runs at machine speed on a disposable DB.
    // The integration suite separately exercises all default quotas over the real HTTP pipeline.
    await asMember(
      cluster.db,
      { tenant_id: smoke.north, user_id: smoke.anna, trace_id: randomUUID() },
      (tx, ctx) => setLimits(tx, ctx, { read: 1500, write: 300, search: 100 }, 1),
    )
    mailbox = await mkdtemp(join(tmpdir(), 'kontur-e2e-mail-'))
    const provider = identity
      ? await (await import('../fixtures/local-provider.js')).testProvider()
      : undefined
    config.IDENTITY_REALMS = provider?.settings
    server = await createServer({
      config,
      db: cluster.db,
      staticRoot,
      telemetry: new Telemetry(() => {}),
      oidcFetch: provider?.send,
    })
    // Let the OS choose and bind the port atomically before accepting any browser traffic.
    await server.app.listen(0, config.API_HOST)
    const address = server.server.server.address()
    if (!address || typeof address === 'string') throw new Error('No TCP address')
    config.API_PORT = address.port
    config.WEB_ORIGIN = `http://127.0.0.1:${address.port}`
    mailPump = deliverMail(mailbox).catch(() => {
      mailFailed = true
    })
    return {
      environment: {
        KONTUR_E2E_ORIGIN: config.WEB_ORIGIN,
        KONTUR_E2E_PASSWORD: password,
        KONTUR_E2E_MAILBOX: mailbox,
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
