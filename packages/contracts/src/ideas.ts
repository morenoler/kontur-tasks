import { z } from 'zod'
import { dateTime, id, pageOf, pageQuery, version } from './base.js'
import { newIssue, issueRef } from './issues.js'
import { person } from './projects.js'
import { discoveryDate, discoveryText } from './discovery.js'
import { ideaEvents, ideaOrders, ideaStages, impacts } from './discovery-options.js'

const stage = z.enum(ideaStages)
const mode = z.enum(['COUNT', 'POINTS'])
const level = z.int().min(-1).max(1)
const decimal = (places: number, max: number) =>
  z
    .number()
    .min(-max)
    .max(max)
    .refine((n) => Number(n.toFixed(places)) === n)
const measurement = decimal(6, 999999999)
const fieldValue = z.union([discoveryText(4000), z.number(), z.boolean()])
const key = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
const values = z.record(key, fieldValue)
const fields = z.record(key, fieldValue.nullable())
const riceInput = {
  reach: z.int().nonnegative().max(2147483647).nullable(),
  impact: z.literal(impacts).nullable(),
  confidence_pct: decimal(4, 100)
    .refine((n) => n >= 0)
    .nullable(),
  effort: decimal(6, 99999999)
    .refine((n) => n > 0)
    .nullable(),
}
const content = z.strictObject({
  type_id: id,
  owner_id: id,
  title: discoveryText(255),
  problem: discoveryText(12000),
  hypothesis: discoveryText(12000),
  expected_effect: discoveryText(12000),
  metric: discoveryText(500),
  target: measurement,
})
const options = z.strictObject({
  ...riceInput,
  mode,
  level,
  start_date: discoveryDate.nullable(),
  end_date: discoveryDate.nullable(),
  rank_value: z.int().min(0).max(2147483647),
  fields,
})
const lifecycle = z.strictObject({
  stage,
  rejection_reason: discoveryText(4000).nullable(),
  actual: measurement.nullable(),
  measured_at: dateTime.nullable(),
})
export const newIdea = content.extend(options.partial().shape)
export const ideaPatch = content
  .extend(options.shape)
  .extend(lifecycle.shape)
  .partial()
  .refine((v) => Object.keys(v).length > 0)
export const ideaCard = content.extend(options.shape).extend(lifecycle.shape).extend({
  id,
  project_id: id,
  project_key: z.string(),
  type_name: z.string(),
  version,
  owner_id: id.nullable(),
  owner: person.nullable(),
  fields: values,
  rice: z.number().nullable(),
  rice_display: z.string().nullable(),
  votes: z.int().nonnegative(),
  voted: z.boolean(),
  created_at: dateTime,
  updated_at: dateTime,
})
export const ideaQuery = pageQuery.extend({
  ordering: z.enum(ideaOrders).optional(),
  stage: stage.optional(),
  q: discoveryText(255).optional(),
  type_id: id.optional(),
})
export const timelineQuery = pageQuery.extend({
  projects: z
    .string()
    .max(3699)
    .refine((v) => {
      const ids = v.split(',')
      return (
        ids.length <= 100 &&
        ids.every((idValue) => id.safeParse(idValue).success) &&
        new Set(ids).size === ids.length
      )
    }),
  stage: stage.optional(),
  q: discoveryText(255).optional(),
})
export const ideaPage = pageOf(ideaCard)
export const ideaVote = z.strictObject({ voted: z.boolean() })
export const ideaNote = z.strictObject({
  kind: z.enum(['COMMENT', 'OBSERVATION']),
  body: discoveryText(12000),
})
export const ideaEvent = z.strictObject({
  id,
  action: z.enum(ideaEvents),
  stage,
  body: z.string().nullable(),
  actor: person.nullable(),
  created_at: dateTime,
})
export const ideaSolution = z.strictObject({ solution_id: id })
export const ideaLink = z.strictObject({
  id,
  title: z.string(),
  stage,
  direction: z.enum(['PROBLEM', 'SOLUTION']),
})
export const deliveryInput = z.union([
  z.strictObject({ issue_id: id }),
  z.strictObject({ new_issue: newIssue.extend({ project_id: id }) }),
])
export const delivery = z.strictObject({
  id,
  issue: issueRef,
  category: z.enum(['TODO', 'IN_PROGRESS', 'DONE']),
  points: z.number().nullable(),
  level: z.int(),
})
export const deliveryResult = z.strictObject({ id, version, issue: issueRef })
export const progressQuery = z.strictObject({
  mode: mode.optional(),
  level: z
    .string()
    .regex(/^(?:-1|0|1)$/)
    .optional(),
})
export const progress = z.strictObject({ mode, level, percent: z.number().min(0).max(100).nullable() })

export type Idea = z.infer<typeof ideaCard>
export type NewIdea = z.infer<typeof newIdea>
export type IdeaPatch = z.infer<typeof ideaPatch>
export type IdeaQuery = z.infer<typeof ideaQuery>
export type TimelineQuery = z.infer<typeof timelineQuery>
export type IdeaNote = z.infer<typeof ideaNote>
export type IdeaEvent = z.infer<typeof ideaEvent>
export type IdeaLink = z.infer<typeof ideaLink>
export type IdeaDeliveryInput = z.infer<typeof deliveryInput>
export type IdeaDelivery = z.infer<typeof delivery>
export type IdeaDeliveryResult = z.infer<typeof deliveryResult>
export type IdeaProgress = z.infer<typeof progress>
export type IdeaProgressQuery = z.infer<typeof progressQuery>
