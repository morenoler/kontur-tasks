import type {
  ChangeParameters,
  ChangeTarget,
  ChangeGate,
  ChangeSummary,
  ChangeVoter,
} from '../../contracts/src/ops-changes.js'
import { requiredApprovals } from '../../contracts/src/ops-change-options.js'
import { invalid } from './errors.js'

export function checkedParameters(input: ChangeParameters, authorId: string): ChangeParameters {
  const ids = input.approver_ids.map((item) => item.toLowerCase())
  if (ids.length !== requiredApprovals(input.risk) || new Set(ids).size !== ids.length)
    invalid('approver_ids', 'INVALID_QUORUM')
  if (ids.includes(authorId.toLowerCase())) invalid('approver_ids', 'AUTHOR_EXCLUDED')
  const start = new Date(input.start_at),
    end = new Date(input.end_at)
  if (!(end > start)) invalid('end_at', 'INVALID_WINDOW')
  return {
    ...input,
    service_id: input.service_id.toLowerCase(),
    approver_ids: ids.sort(),
    start_at: start.toISOString(),
    end_at: end.toISOString(),
  }
}

type Evaluation = ChangeTarget & {
  start_at: Date
  end_at: Date
  state: ChangeSummary['state']
  version: number
  risk: ChangeSummary['risk']
  author_id: string
  status: string
  voters: Pick<ChangeVoter, 'user_id' | 'decision'>[]
  eligible: ReadonlySet<string>
}
export function approvalValid(window: Pick<Evaluation, 'risk' | 'author_id' | 'voters' | 'eligible'>) {
  const ids = window.voters.map((member) => member.user_id)
  return (
    ids.length === requiredApprovals(window.risk) &&
    new Set(ids).size === ids.length &&
    !ids.includes(window.author_id) &&
    window.voters.every((member) => member.decision === 'APPROVE' && window.eligible.has(member.user_id))
  )
}

// A positive check is a point-in-time answer. The state-changing operation
// must re-evaluate the exact same policy while holding the reservation lock.
export function checkGate(window: Evaluation, target: ChangeTarget, now: Date): ChangeGate {
  const deny = (reason: ChangeGate['reason']): ChangeGate => ({
    version: window.version,
    allowed: false,
    reason,
    valid_until: null,
  })
  if (['RUNNING', 'VERIFIED', 'ROLLED_BACK'].includes(window.state)) return deny('ALREADY_STARTED')
  if (window.state !== 'RESERVED' || window.status !== 'CHANGE_RESERVED') return deny('NOT_RESERVED')
  if (window.environment !== target.environment) return deny('ENVIRONMENT_MISMATCH')
  if (window.artifact_ref !== target.artifact_ref) return deny('ARTIFACT_MISMATCH')
  if (!approvalValid(window)) return deny('APPROVALS_INVALID')
  if (!Number.isFinite(now.getTime()) || !(window.end_at > window.start_at)) return deny('CHECK_FAILED')
  if (now < window.start_at) return deny('TOO_EARLY')
  if (now >= window.end_at) return deny('EXPIRED')
  return {
    version: window.version,
    allowed: true,
    reason: 'APPROVED',
    valid_until: window.end_at.toISOString(),
  }
}
