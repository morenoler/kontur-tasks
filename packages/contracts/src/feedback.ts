import { z } from 'zod'
import { dateTime, id, pageOf, pageQuery, version } from './base.js'
import { discoveryText } from './discovery.js'
import { person } from './projects.js'

const name = discoveryText(255)
const reference = discoveryText(160)
const readers = z
  .array(id)
  .max(200)
  .refine((ids) => new Set(ids.map((value) => value.toLowerCase())).size === ids.length)
export const registerSource = z.strictObject({ name: discoveryText(120), owner_id: id })
export const feedbackSource = z.strictObject({
  id,
  version,
  project_id: id,
  name: discoveryText(120),
  owner: person.nullable(),
})
const metadata = z.strictObject({
  customer_id: reference,
  author: name,
  organization_id: reference,
  organization: name,
  occurred_at: dateTime,
})
// Offsets are Unicode code points in the exact original string, including surrounding whitespace.
const body = z
  .string()
  .min(1)
  .max(32000)
  .refine((value) => !!value.trim() && !value.includes('\0') && !/[\ud800-\udfff]/u.test(value))
export const revisionInput = metadata.extend({ body, readers })
export const importInput = revisionInput.extend({ source_id: id, external_key: name })
export const audienceInput = z.strictObject({ readers, confirmed: z.boolean() })
export const inboxQuery = pageQuery.extend({
  q: discoveryText(120).optional(),
  status: z.enum(['PRIVATE', 'SHARED']).optional(),
})
export const receipt = z.strictObject({ id, version })
export const itemSummary = metadata.extend({
  id,
  version,
  project_id: id,
  revision: version,
  source: feedbackSource,
  external_key: name,
  approved_at: dateTime.nullable(),
  created_at: dateTime,
  can_manage: z.boolean(),
})
export const feedbackItem = itemSummary.extend({ body, readers: z.array(person) })
const fragment = z.strictObject({
  item_id: id,
  revision: version,
  start: z.int().min(0).max(31999),
  end: z.int().positive().max(32000),
})
export const signalInput = z.strictObject({
  project_id: id,
  title: name,
  excerpts: z
    .array(fragment.refine((part) => part.end > part.start && part.end - part.start <= 4000))
    .min(1)
    .max(30),
})
export const linkSignal = z.strictObject({ signal_id: id })
const totals = z.strictObject({ customers: z.int().nonnegative(), organizations: z.int().nonnegative() })
export const signalSummary = totals.extend({
  id,
  version,
  project_id: id,
  title: name.nullable(),
  created_at: dateTime,
})
export const signalDetail = signalSummary.extend({
  excerpts: z.array(
    fragment.extend({ ...metadata.shape, quote: z.string().min(1), source_name: discoveryText(120) }),
  ),
  ideas: z.array(z.strictObject({ id, title: name })),
})
export const ideaSignalPage = pageOf(signalSummary).extend({ totals })

export type RegisterSource = z.infer<typeof registerSource>
export type FeedbackSource = z.infer<typeof feedbackSource>
export type FeedbackImport = z.infer<typeof importInput>
export type FeedbackRevision = z.infer<typeof revisionInput>
export type FeedbackAudience = z.infer<typeof audienceInput>
export type FeedbackReceipt = z.infer<typeof receipt>
export type FeedbackQuery = z.infer<typeof inboxQuery>
export type FeedbackSummary = z.infer<typeof itemSummary>
export type FeedbackItem = z.infer<typeof feedbackItem>
export type SignalInput = z.infer<typeof signalInput>
export type SignalSummary = z.infer<typeof signalSummary>
export type SignalDetail = z.infer<typeof signalDetail>
export type IdeaSignalPage = z.infer<typeof ideaSignalPage>
export type LinkSignal = z.infer<typeof linkSignal>
