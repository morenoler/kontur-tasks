import { listActiveTenantIds, withTenant, type Db } from '../../../packages/db/src/index.js'
import { ollama } from '../../../packages/adapters/src/ai-ollama.js'
import { aiRuntime, type AiConfig } from '../../../packages/adapters/src/ai-runtime.js'
import { claimInference, finishInference, type AiJob } from '../../../packages/domain/src/ai-worker.js'
import {
  claimDialogue,
  finishDialogue,
  type DialogueJob,
} from '../../../packages/domain/src/dialogue-worker.js'
import { expireAi } from '../../../packages/domain/src/ai-lifecycle.js'
import { recordUsage } from '../../../packages/domain/src/ai-usage.js'
import type { AiProvider } from '../../../packages/domain/src/ai-provider.js'

export function aiRunner(db: Db, config: AiConfig, provider: AiProvider = ollama(config)) {
  const runtime = aiRuntime(config)
  let nextSweep = 0
  let portalFirst = false
  return async (signal?: AbortSignal) => {
    const first = portalFirst
    portalFirst = !portalFirst
    const sweep = Date.now() >= nextSweep
    const tenants = await listActiveTenantIds(db)
    let completed = 0
    for (const tenant of tenants) {
      if (signal?.aborted) break
      if (sweep) await withTenant(db, tenant, (tx) => expireAi(tx, new Date()))
      // Alternate the preferred queue to avoid starving either audience.
      const job = await withTenant<AiJob | DialogueJob | false | undefined>(db, tenant, async (tx) => {
        const workspace = () => claimInference(tx, tenant, runtime)
        const portal = () => claimDialogue(tx, tenant, runtime)
        return first ? ((await portal()) ?? workspace()) : ((await workspace()) ?? portal())
      })
      if (job === undefined) continue
      completed++
      if (!job) continue
      // Never keep a database lease across a provider call. Store the meter
      // independently so invalid output or cancellation cannot erase a bill.
      const answer = await provider(job.turn, signal).catch(() => ({ status: 'UNAVAILABLE' }) as const)
      if ('usage' in answer && answer.usage)
        await withTenant(db, tenant, (tx) => recordUsage(tx, job.id, answer.usage))
      await withTenant(db, tenant, (tx) =>
        'dialogue_id' in job
          ? finishDialogue(tx, tenant, runtime, job, answer)
          : finishInference(tx, tenant, runtime, job, answer),
      )
    }
    if (sweep) nextSweep = Date.now() + 60000
    return completed
  }
}
