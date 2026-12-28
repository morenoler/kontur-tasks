import { aiRuntime } from '../../../packages/adapters/src/ai-runtime.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import type { AiRequest, AiApproval } from '../../../packages/contracts/src/ai-model.js'
import {
  startSession,
  listSessions,
  cancelSession,
  getSession,
} from '../../../packages/domain/src/ai-state.js'
import { applySession } from '../../../packages/domain/src/ai-write.js'
import { usageReport } from '../../../packages/domain/src/ai-usage.js'
import type { Routes } from './http.js'

export function registerAiSessions(routes: Routes) {
  const runtime = aiRuntime(routes.services.config)
  routes.tenant('ai.start', ({ tx, actor, body }) => startSession(tx, actor, runtime, body as AiRequest))
  routes.tenant('ai.list', ({ tx, actor, secret, query }) =>
    listSessions(tx, actor, secret, query as PageQuery),
  )
  routes.tenant('ai.session', ({ tx, actor, params }) => getSession(tx, actor, runtime, params.id!))
  routes.tenant('ai.apply', ({ tx, actor, params, body, version }) =>
    applySession(tx, actor, runtime, params.id!, body as AiApproval, version),
  )
  routes.tenant('ai.cancel', ({ tx, actor, params, version }) =>
    cancelSession(tx, actor, params.id!, version),
  )
  routes.tenant('aiAdmin.usage', ({ tx, actor }) => usageReport(tx, actor))
}
