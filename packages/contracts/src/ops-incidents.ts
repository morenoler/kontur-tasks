import { z } from 'zod'
import { id, version, dateTime, pageOf, pageQuery } from './base.js'

export const severities = ['SEV1', 'SEV2', 'SEV3', 'SEV4'] as const
const severity = z.enum(severities)
const description = (max = 4000) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((t) => !t.includes('\0'))
const summary = description(255)
const empty = z
  .string()
  .trim()
  .max(8000)
  .refine((t) => !t.includes('\0'))
const person = z.strictObject({ id, name: z.string() })
const ref = z.strictObject({ id, key: z.string(), summary: z.string() })
const refs = z.array(ref)
const ids = z
  .array(id)
  .max(100)
  .refine((v) => new Set(v.map((i) => i.toLowerCase())).size === v.length)
export const alertInput = z.strictObject({
  service_id: id,
  external_event_id: description(200),
  fingerprint: description(200),
  severity,
  kind: z.enum(['FAILURE', 'RECOVERY']),
  summary,
  occurred_at: dateTime,
})
export const alertResult = z.strictObject({ id, group_id: id, incident_id: id.nullable() })
export const sourceInput = z.strictObject({ name: description(100) })
export const source = z.strictObject({
  id,
  version,
  service_id: id,
  name: z.string(),
  active: z.boolean(),
  created_at: dateTime,
  signing_secret: z.string().optional(),
})
export const sources = z.strictObject({ data: z.array(source) })
export const group = z.strictObject({
  id,
  version,
  service_id: id,
  fingerprint: z.string(),
  summary: z.string(),
  severity,
  first_at: dateTime,
  last_at: dateTime,
  recovered_at: dateTime.nullable(),
  incident_id: id.nullable(),
  event_count: version,
})
export const incidentState = z.enum(['DETECTED', 'ACKNOWLEDGED', 'RECOVERED', 'CLOSED'])
export const incidentSummary = z.strictObject({
  id,
  version,
  service_id: id,
  issue: ref,
  severity,
  state: incidentState,
  started_at: dateTime,
  acknowledged_at: dateTime.nullable(),
  acknowledged_by: person.nullable(),
  recovered_at: dateTime.nullable(),
  closed_at: dateTime.nullable(),
})
export const actionInput = z.strictObject({ summary, owner_id: id, due_date: z.iso.date() })
export const action = z.strictObject({ id, issue: ref, owner: person, due_date: z.iso.date() })
export const reviewInput = z.strictObject({ timeline: empty, lessons: empty, no_actions_reason: empty })
export const updateInput = z.strictObject({
  impact: description(2000),
  next_update_at: dateTime,
  request_ids: ids,
  confirmed: z.literal(true),
})
export const linkInput = z.strictObject({ request_id: id })
export const problemInput = z.strictObject({
  service_id: id,
  summary,
  root_cause: empty,
  workaround: empty,
  incident_ids: ids,
})
export const problemEdit = problemInput.omit({ service_id: true, summary: true })
export const problem = z.strictObject({
  id,
  version,
  service_id: id,
  issue: ref,
  root_cause: z.string(),
  workaround: z.string(),
  closed: z.boolean(),
  incidents: refs,
})
export const timelineItem = z.strictObject({
  id,
  kind: z.enum([
    'FAILURE',
    'RECOVERY',
    'TRANSITION',
    'ACK',
    'COMMENT',
    'UPDATE',
    'ESCALATION',
    'ACTION',
    'LINK',
    'REVIEW',
  ]),
  at: dateTime,
  text: z.string(),
  author: z.string().nullable(),
})
export const incident = incidentSummary.extend({
  can_respond: z.boolean(),
  review: reviewInput,
  actions: z.array(action),
  requests: refs,
  problems: refs,
  events: z.array(timelineItem),
  groups: z.array(group),
})
export const workspace = z.strictObject({
  service_id: id,
  can_respond: z.boolean(),
  groups: pageOf(group),
  incidents: pageOf(incidentSummary),
  problems: pageOf(problem),
})
export const workspaceQuery = pageQuery.extend({
  section: z.enum(['groups', 'incidents', 'problems']).optional(),
  include_closed: z.enum(['true', 'false']).optional(),
})
export type AlertInput = z.infer<typeof alertInput>
export type AlertResult = z.infer<typeof alertResult>
export type AlertSource = z.infer<typeof source>
export type AlertGroup = z.infer<typeof group>
export type IncidentSummary = z.infer<typeof incidentSummary>
export type Incident = z.infer<typeof incident>
export type OpsWorkspace = z.infer<typeof workspace>
export type WorkspaceQuery = z.infer<typeof workspaceQuery>
export type IncidentActionInput = z.infer<typeof actionInput>
export type IncidentReview = z.infer<typeof reviewInput>
export type IncidentUpdateInput = z.infer<typeof updateInput>
export type TimelineItem = z.infer<typeof timelineItem>
export type ProblemInput = z.infer<typeof problemInput>
export type ProblemEdit = z.infer<typeof problemEdit>
export type OpsProblem = z.infer<typeof problem>
