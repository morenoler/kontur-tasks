import { z } from 'zod'
import { id, version, dateTime, pageQuery, pageOf } from './base.js'
import { schema as form, submission } from './forms.js'
import { vote } from './approvals.js'
export const text = (n: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(n)
    .refine((v) => !v.includes('\0'))
const ids = (n: number) =>
  z
    .array(id)
    .max(n)
    .refine((v) => new Set(v.map((s) => s.toLowerCase())).size === v.length)
const title = text(120)
const slug = z.string().regex(/^[a-z][a-z0-9-]{1,62}$/)
const locale = z.enum(['ru', 'en'])
const theme = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const channel = z.enum(['PORTAL', 'EMAIL', 'CHAT', 'WIDGET'])
const area = z.enum(['INTERNAL', 'SHARED'])
const field = z.enum(['organizations', 'products', 'terms', 'requests', 'notes'])
const profileText = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .refine((v) => !v.includes('\0'))
const profileFields = {
  products: z.array(title).max(100).optional(),
  terms: profileText(4000).optional(),
  notes: profileText(16000).optional(),
}
const link = z.strictObject({ id, name: z.string() })
const list = <T extends z.ZodType>(item: T) => z.strictObject({ data: z.array(item) })
const info = z.strictObject({ id, brand_id: id, name: title, slug, locale, theme })
const summary = z.strictObject({
  id,
  version,
  key: z.string(),
  summary: z.string(),
  service: z.string(),
  status: z.string(),
  closed: z.boolean(),
  created_at: dateTime,
  updated_at: dateTime,
})
const attachment = z.strictObject({
  id,
  filename: z.string(),
  size_bytes: z.int().positive(),
  media_type: z.string(),
})
const replyItem = z.strictObject({
  id,
  author: z.string(),
  mine: z.boolean(),
  body: z.string(),
  created_at: dateTime,
  updated_at: dateTime,
  attachments: z.array(attachment),
  article_id: id.nullable(),
})
const answers = submission.shape.answers
const formItem = z.strictObject({ id, version, form, answers: answers.nullable(), can_answer: z.boolean() })
const articleRating = z.strictObject({ score: z.int().min(1).max(5), comment: z.string() })
const request = summary.extend({
  form,
  answers,
  attachments: z.array(attachment),
  replies: z.array(replyItem),
  forms: z.array(formItem),
  can_reply: z.boolean(),
  can_share: z.boolean(),
  can_rate: z.boolean(),
  rating: articleRating.nullable(),
  shared_org: link.nullable(),
  organizations: z.array(link),
  url: z.string(),
})
const catalogType = z.strictObject({
  id,
  name: title,
  summary_key: z.string(),
  form,
  can_ask: z.boolean().optional(),
})
export const portalList = list(info)
export const catalog = z.strictObject({
  portal: info,
  services: z.array(catalogType),
  can_upload: z.boolean(),
  can_create: z.boolean(),
})
export const requests = pageOf(summary)
export const requestQuery = pageQuery.extend({
  q: text(200).optional(),
  closed: z.enum(['true', 'false']).optional(),
})
export const portalCreate = z.strictObject({
  request_type_id: id,
  form_revision_id: id,
  answers,
  attachment_ids: ids(10),
})
export const reply = z.strictObject({ body: text(30000), attachment_ids: ids(10) })
export const customerShare = z.strictObject({ shared_org_id: id.nullable() })
export const answerForm = z.strictObject({ answers })
export const portalRequest = request
export const portalDecision = z.strictObject({
  id,
  version,
  round: version,
  key: z.string(),
  service: z.string(),
  summary: z.string(),
  state: z.enum(['OPEN', 'APPROVED', 'REJECTED', 'CANCELLED']),
  decision: vote.shape.decision.nullable(),
  can_vote: z.boolean(),
  created_at: dateTime,
})
export const portalDecisions = pageOf(portalDecision)
export type PortalSummary = z.infer<typeof info>
export type PortalCatalog = z.infer<typeof catalog>
export type PortalRequest = z.infer<typeof request>
export type PortalRequests = z.infer<typeof requests>
export type PortalQuery = z.infer<typeof requestQuery>
export type PortalCreation = z.infer<typeof portalCreate>
export type PortalReply = z.infer<typeof reply>
export type PortalAnswer = z.infer<typeof answerForm>
export type PortalDecision = z.infer<typeof portalDecision>
export type PortalFile = z.infer<typeof attachment>
export type PortalForm = z.infer<typeof formItem>

const route = z.strictObject({ service_name: title.nullable(), project_id: id })
const brand = z.strictObject({
  name: title,
  theme,
  locale,
  enabled: z.boolean(),
  channels: z
    .array(channel)
    .min(1)
    .max(4)
    .refine((v) => new Set(v).size === v.length),
  team_ids: ids(100),
  assistant: profileText(2000),
  routes: z.array(route).max(100),
})
export const createPortal = brand.extend({ slug, project_id: id })
export const updatePortal = brand
export const publishType = z.strictObject({
  name: title,
  project_id: id,
  form_revision_id: id,
  status_map: z.record(id, title),
  enabled: z.boolean(),
})
export const typeInfo = publishType.extend({ id, version, form_id: id, type_id: id, stale: z.boolean() })
export const servicePortal = createPortal.extend({ id, brand_id: id, version, services: z.array(typeInfo) })
export const servicePortals = list(servicePortal).extend({ can_manage: z.boolean() })
export const orgEdit = z.strictObject({ name: title, active: z.boolean(), user_ids: ids(500) })
export const org = orgEdit.extend({ id, version })
export const orgs = list(org)
const flag = z.strictObject({ field, can_read: z.boolean(), can_write: z.boolean() })
export const grantFields = z.strictObject({
  user_id: id,
  grants: z
    .array(flag)
    .max(5)
    .refine((v) => new Set(v.map((f) => f.field)).size === v.length),
})
export const grantList = list(grantFields)
export const addProfile = z.strictObject({ user_id: id })
export const profilePatch = z
  .strictObject({ active: z.boolean().optional(), ...profileFields, org_ids: ids(100).optional() })
  .refine((v) => Object.keys(v).length > 0)
export const profile = z.strictObject({
  id,
  version,
  user_id: id,
  name: z.string(),
  email: z.string(),
  active: z.boolean(),
  ...profileFields,
  organizations: z.array(link).optional(),
  requests: z.array(summary).optional(),
  writable: z.array(field),
})
export const profiles = pageOf(profile)
export const profileQuery = pageQuery.extend({ q: text(150).optional() })
export const serviceShare = customerShare.extend({ participant_ids: ids(100) })
export const agentReply = reply.extend({ visibility: area })
export const attachForm = z.strictObject({ form_revision_id: id, visibility: area })
export const agentRequestSchema = z.strictObject({
  id,
  version,
  key: z.string(),
  issue_id: id,
  project_id: id,
  portal_id: id,
  brand_id: id,
  channel,
  requester: link,
  service: title,
  status: z.string(),
  form,
  answers,
  forms: z.array(formItem.extend({ visibility: area })),
  can_note: z.boolean(),
  can_reply: z.boolean(),
  shared_org_id: id.nullable(),
  participant_ids: z.array(id),
})
export type ServicePortal = z.infer<typeof servicePortal>
export type ServicePortals = z.infer<typeof servicePortals>
export type NewPortal = z.infer<typeof createPortal>
export type PortalEdit = z.infer<typeof updatePortal>
export type ServiceTypeInput = z.infer<typeof publishType>
export type ServiceType = z.infer<typeof typeInfo>
export type CustomerOrg = z.infer<typeof org>
export type CustomerOrgEdit = z.infer<typeof orgEdit>
export type CustomerProfile = z.infer<typeof profile>
export type CustomerProfileEdit = z.infer<typeof profilePatch>
export type ProfileQuery = z.infer<typeof profileQuery>
export type ProfileGrants = z.infer<typeof grantFields>
export type ServiceShare = z.infer<typeof serviceShare>
export type ServiceResponse = z.infer<typeof agentReply>
export type ExtraForm = z.infer<typeof attachForm>
export type ServiceRequest = z.infer<typeof agentRequestSchema>
export const identification = z.strictObject({ id })
