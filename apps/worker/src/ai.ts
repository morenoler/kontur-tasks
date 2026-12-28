import { listActiveTenantIds, withTenant, type Db } from '../../../packages/db/src/index.js'
import { ollama } from '../../../packages/adapters/src/ai-ollama.js'
import { aiRuntime, type AiConfig } from '../../../packages/adapters/src/ai-runtime.js'
import { claimInference, finishInference } from '../../../packages/domain/src/ai-worker.js'
import { expireAi } from '../../../packages/domain/src/ai-lifecycle.js'
import { recordUsage } from '../../../packages/domain/src/ai-usage.js'
import type { AiProvider } from '../../../packages/domain/src/ai-provider.js'

export function aiRunner(db: Db, config: AiConfig, provider: AiProvider = ollama(config)) {
  const runtime = aiRuntime(config)
  let nextSweep = 0
  return async (signal?: AbortSignal) => {
    const sweep = Date.now() >= nextSweep
    const tenants = await listActiveTenantIds(db)
    let completed = 0
    for (const tenant of tenants) {
      if (signal?.aborted) break
      if (sweep) await withTenant(db, tenant, (tx) => expireAi(tx, new Date()))
      const job = await withTenant(db, tenant, (tx) => claimInference(tx, tenant, runtime))
      if (job === undefined) continue
      completed++
      if (!job) continue
      // Never keep a database lease across a provider call. Store the meter
      // independently so invalid output or cancellation cannot erase a bill.
      const answer = await provider(job.turn, signal).catch(() => ({ status: 'UNAVAILABLE' }) as const)
      if ('usage' in answer && answer.usage)
        await withTenant(db, tenant, (tx) => recordUsage(tx, job.id, answer.usage))
      await withTenant(db, tenant, (tx) => finishInference(tx, tenant, runtime, job, answer))
    }
    if (sweep) nextSweep = Date.now() + 60000
    return completed
  }
}
