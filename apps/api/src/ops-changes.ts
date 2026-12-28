import type {
  ChangeEdit,
  ChangeQuery,
  ChangeVote,
  NewChange,
  ChangeTarget,
  ChangeStart,
  ChangeResult,
} from '../../../packages/contracts/src/ops-changes.js'
import {
  readChange,
  listChanges,
  getChange,
  changeHistory,
} from '../../../packages/domain/src/ops-change-read.js'
import { changeGate, startChange, finishChange } from '../../../packages/domain/src/ops-change-gate.js'
import {
  createChange,
  updateChange,
  voteChange,
  type ChangeActions,
} from '../../../packages/domain/src/ops-changes.js'
import { notifyChangeReview } from '../../../packages/domain/src/notifications.js'
import { createOpsIssue, transitionOpsIssue } from '../../../packages/domain/src/ops-issues.js'
import { requireOpsService } from '../../../packages/domain/src/ops-services.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import type { Routes, TenantContext } from './http.js'

const actions: ChangeActions = { createOpsIssue, transitionOpsIssue, notifyChangeReview }
const respondent = ({ tx, actor, params }: TenantContext) => readChange(tx, actor, params.id!, 'respond')
export function registerOpsChanges(routes: Routes) {
  routes.tenant('opsChange.list', ({ tx, actor, secret, query }) =>
    listChanges(tx, actor, secret, query as ChangeQuery),
  )
  routes.tenant('opsChange.get', ({ tx, actor, params }) => getChange(tx, actor, params.id!))
  routes.tenant('opsChange.history', ({ tx, actor, params, secret, query }) =>
    changeHistory(tx, actor, secret, params.id!, query as { limit?: number; cursor?: string }),
  )
  routes.tenant(
    'opsChange.create',
    ({ tx, actor, body }) => createChange(tx, actor, actions, body as NewChange),
    ({ tx, actor, body }) => requireOpsService(tx, actor, (body as NewChange).service_id, 'respond'),
  )
  routes.tenant(
    'opsChange.update',
    ({ tx, actor, body, params, version }) =>
      updateChange(tx, actor, actions, params.id!, body as ChangeEdit, version),
    async (ctx) => {
      const row = await respondent(ctx)
      if (row.author_id !== ctx.actor.user_id) throw new Problem('FORBIDDEN')
    },
  )
  for (const name of ['approve', 'reject'] as const) {
    routes.tenant(
      'opsChange.' + name,
      ({ tx, actor, body, params, version }) =>
        voteChange(
          tx,
          actor,
          actions,
          params.id!,
          name === 'approve' ? 'APPROVE' : 'REJECT',
          body as ChangeVote,
          version,
        ),
      async (ctx) => {
        const row = await respondent(ctx)
        if (!row.voters.some((v) => v.user_id === ctx.actor.user_id)) throw new Problem('FORBIDDEN')
      },
    )
  }
  routes.tenant('opsChange.gate', ({ tx, actor, params, query }) =>
    changeGate(tx, actor, params.id!, query as ChangeTarget),
  )
  routes.tenant(
    'opsChange.start',
    ({ tx, actor, params, body, version }) =>
      startChange(tx, actor, actions, params.id!, body as ChangeStart, version),
    respondent,
  )
  routes.tenant(
    'opsChange.result',
    ({ tx, actor, params, body, version }) =>
      finishChange(tx, actor, actions, params.id!, body as ChangeResult, version),
    respondent,
  )
}
