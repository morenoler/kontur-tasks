import type { Vote } from '../../../packages/contracts/src/approvals.js'
import { castVote, listApprovals, voterAccess } from '../../../packages/domain/src/approvals.js'
import type { Routes } from './http.js'

export function registerApprovals(routes: Routes) {
  routes.tenant('approval.list', ({ tx, actor, params, query, secret }) =>
    listApprovals(tx, actor, secret, params.id!, query as { limit?: number; cursor?: string }),
  )
  routes.tenant(
    'approval.vote',
    ({ tx, actor, params, body, version }) => castVote(tx, actor, params.id!, body as Vote, version!),
    ({ tx, actor, params }) => voterAccess(tx, actor, params.id!),
  )
}
