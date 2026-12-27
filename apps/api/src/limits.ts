import type { z } from 'zod'
import type { changes } from '../../../packages/contracts/src/limits.js'
import { getLimits, setLimits } from '../../../packages/domain/src/rate-limits.js'
import type { Routes } from './http.js'
export function registerLimits(routes: Routes) {
  routes.tenant('limits.get', ({ tx, actor }) => getLimits(tx, actor))
  routes.tenant('limits.edit', ({ tx, actor, body, version }) =>
    setLimits(tx, actor, body as z.infer<typeof changes>, version),
  )
}
