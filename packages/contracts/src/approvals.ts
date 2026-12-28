import { z } from 'zod'
import {
  id,
  dateTime,
  version,
  pageOf,
  pageQuery,
  errorCase,
  exampleId as uid,
  tenant,
  type Operation,
} from './base.js'

const policy = z.enum(['ALL', 'QUORUM'])
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/)
const outcome = z.strictObject({ code, resolution_id: id.optional() })
export const approvalRule = z
  .strictObject({
    policy,
    quorum: z.int().positive().max(100).optional(),
    voters: z
      .array(id)
      .min(1)
      .max(100)
      .refine((v) => new Set(v.map((s) => s.toLowerCase())).size === v.length),
    approve: outcome,
    reject: outcome,
    cancel: z
      .array(code)
      .max(100)
      .refine((v) => new Set(v).size === v.length),
  })
  .refine((r) => (r.policy === 'ALL' ? r.quorum === undefined : !!r.quorum && r.quorum <= r.voters.length))
const decision = z.enum(['APPROVE', 'REJECT'])
const comment = z
  .string()
  .trim()
  .min(1)
  .max(4000)
  .refine((s) => !s.includes('\0'))
export const vote = z.strictObject({ decision, comment: comment.optional() })
const voter = z.strictObject({
  user_id: id,
  name: z.string(),
  decision: decision.nullable(),
  voted_at: dateTime.nullable(),
  comment: comment.nullable(),
})
const approval = z.strictObject({
  id,
  version,
  issue_id: id,
  round: version,
  policy,
  quorum: version,
  state: z.enum(['OPEN', 'APPROVED', 'REJECTED', 'CANCELLED']),
  created_at: dateTime,
  closed_at: dateTime.nullable(),
  voters: z.array(voter),
  decisions: z.array(decision),
})
const result = z.strictObject({ approval, issue_version: version })
export type ApprovalRule = z.infer<typeof approvalRule>
export type Approval = z.infer<typeof approval>
export type Vote = z.infer<typeof vote>
export type VoteResult = z.infer<typeof result>
const now = '2026-06-12T12:00:00.000Z'
const first = { user_id: uid, name: 'Анна', decision: null, voted_at: null, comment: null }
const example = {
  id: uid,
  version: 1,
  issue_id: uid,
  round: 1,
  state: 'OPEN',
  policy: 'ALL',
  quorum: 1,
  created_at: now,
  closed_at: null,
  voters: [first],
  decisions: ['APPROVE', 'REJECT'],
}
export const approvalOperations: Operation[] = [
  {
    id: 'approval.list',
    method: 'GET',
    path: tenant + '/issues/{id}/approvals',
    summary: 'Получить раунды согласования и доступные решения',
    scope: 'issue',
    query: pageQuery,
    response: pageOf(approval),
    examples: [
      { result: { data: [example], has_more: false, next_cursor: null } },
      errorCase(404, 'NOT_FOUND'),
    ],
  },
  {
    id: 'approval.vote',
    method: 'POST',
    path: tenant + '/approvals/{id}/votes',
    summary: 'Зафиксировать решение по версии раунда и при необходимости выполнить переход',
    scope: 'issue',
    request: vote,
    match: true,
    response: result,
    examples: [
      {
        body: { decision: 'APPROVE' },
        result: {
          approval: {
            ...example,
            state: 'APPROVED',
            version: 2,
            closed_at: now,
            decisions: [],
            voters: [{ ...first, decision: 'APPROVE', voted_at: now }],
          },
          issue_version: 4,
        },
      },
      errorCase(409, 'CONFLICT'),
    ],
  },
]
