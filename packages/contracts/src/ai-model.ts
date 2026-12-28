import { z } from 'zod'
import { id, version, dateTime } from './base.js'
import { aiCommands, aiEditorTasks, aiFields, aiModes, aiStates } from './ai-options.js'

const plain = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine((s) => !s.includes('\0') && !/[\uD800-\uDFFF]/u.test(s))
const distinct = (ids: string[]) => new Set(ids.map((s) => s.toLowerCase())).size === ids.length
const ids = z.array(id).min(1).max(10).refine(distinct)
const root = z.strictObject({ project_id: id })
const sources = root.extend({ issue_ids: ids })
const instruction = plain(12000)
export const aiRequest = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('NOTES'),
    instruction,
    targets: root.extend({ type_ids: ids.optional() }),
  }),
  z.strictObject({ mode: z.literal('SEARCH'), instruction, targets: root }),
  z.strictObject({
    mode: z.literal('EDITOR'),
    instruction,
    targets: root.extend({ source: z.strictObject({ id, version }).optional() }),
    fragment: plain(20000),
    field: z.enum(['SUMMARY', 'DESCRIPTION']),
    operation: z.enum(aiEditorTasks),
  }),
  z.strictObject({ mode: z.literal('SUMMARY'), instruction, targets: sources }),
  z.strictObject({
    mode: z.literal('AGENT'),
    instruction,
    targets: sources,
    commands: z.array(z.enum(aiCommands)).min(1).max(4).refine(distinct),
    budget: z.int().min(1).max(25),
  }),
])
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const aiApproval = z.strictObject({
  selected_action_ids: z.array(id).min(1).max(25).refine(distinct),
  digest,
})
export const aiReceipt = z.strictObject({ id, version, state: z.enum(aiStates) })
const reference = z.strictObject({ id, key: z.string(), summary: z.string(), version })
const values = z.strictObject({
  summary: z.string().optional(),
  description: z.string().optional(),
  points: z.number().nullable().optional(),
  due_date: z.string().nullable().optional(),
})
const action = z.discriminatedUnion('kind', [
  z.strictObject({
    id,
    kind: z.literal('CREATE'),
    ref: z.string(),
    parent_ref: z.string().nullable(),
    type_id: id,
    type_name: z.string(),
    after: values.extend({ summary: z.string() }),
    missing: z.array(z.string()),
    similar: z.array(reference),
  }),
  z.strictObject({ id, kind: z.literal('UPDATE'), issue: reference, before: values, after: values }),
  z.strictObject({ id, kind: z.literal('COMMENT'), issue: reference, body: z.string() }),
  z.strictObject({
    id,
    kind: z.literal('LINK'),
    issue: reference,
    target: reference,
    relation: z.enum(['RELATES', 'BLOCKS', 'DUPLICATES']),
  }),
  z.strictObject({
    id,
    kind: z.literal('QUERY'),
    jql: z.string(),
    conditions: z.array(z.string()),
    ambiguities: z.array(z.string()),
  }),
  z.strictObject({ id, kind: z.literal('INSERT'), operation: z.enum(aiEditorTasks), text: z.string() }),
  z.strictObject({ id, kind: z.literal('DRAFT'), text: z.string(), citations: z.array(z.string()) }),
])
const evidence = z.strictObject({
  ref: z.string(),
  issue_id: id,
  issue_key: z.string(),
  version,
  field: z.enum(aiFields),
  value: z.string(),
  comment_id: id.optional(),
  at: dateTime.optional(),
})
export const aiFailure = z.enum([
  'UNAVAILABLE',
  'TIMEOUT',
  'INTERRUPTED',
  'INVALID_RESPONSE',
  'STALE_SOURCE',
  'EXPIRED',
  'ACCESS_CHANGED',
  'QUOTA_EXCEEDED',
])
const result = z.strictObject({ action_id: id, issue_id: id.optional(), key: z.string().optional() })
const review = z.strictObject({
  digest,
  expires_at: dateTime,
  text: z.string(),
  evidence_refs: z.array(evidence),
  diff: z.array(action),
  warnings: z.array(z.string()),
  journal: z.array(
    z.strictObject({
      step: z.enum(['PLAN', 'READ', 'PROPOSE']),
      items: z.array(z.string()),
    }),
  ),
})
export const aiSummary = aiReceipt.extend({
  mode: z.enum(aiModes),
  created_at: dateTime,
  updated_at: dateTime,
})
export const aiSession = aiSummary.extend({
  review: review.nullable(),
  failure: aiFailure.nullable(),
  results: z.array(result),
})
export type AiRequest = z.infer<typeof aiRequest>
export type AiApproval = z.infer<typeof aiApproval>
export type AiReceipt = z.infer<typeof aiReceipt>
export type AiAction = z.infer<typeof action>
export type AiReview = z.infer<typeof review>
export type AiSummary = z.infer<typeof aiSummary>
export type AiSession = z.infer<typeof aiSession>
export type AiEvidence = z.infer<typeof evidence>
export type AiValues = z.infer<typeof values>
export type AiFailure = z.infer<typeof aiFailure>
export type AiResult = z.infer<typeof result>
export type AiReference = z.infer<typeof reference>
