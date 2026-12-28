import { z } from 'zod'
import { dateTime, id, version, pageQuery } from './base.js'
import { issueRef } from './issues.js'
import { person } from './projects.js'
import { discoveryText, discoveryDate as date } from './discovery.js'

const name = discoveryText(160)
const named = z.strictObject({ id, name: z.string() })
const header = z.strictObject({ id, version })
export const programInput = z.strictObject({ name, goal_id: id, manager_id: id })
export const programEdit = programInput.omit({ goal_id: true })
export const program = header.extend({
  name,
  goal: named,
  manager: person,
  can_edit: z.boolean(),
  can_manage: z.boolean(),
})
export const programsQuery = pageQuery.extend({ goal_id: id.optional() })
export const incrementQuery = pageQuery.extend({ program_id: id })
const selection = z
  .array(id)
  .min(1)
  .max(500)
  .refine((ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length)
export const periodInput = z.strictObject({
  name,
  scenario_id: id,
  scenario_version: version,
  start_date: date,
  end_date: date,
  epic_ids: selection,
})
export const incrementInput = periodInput.extend({ program_id: id })
const period = z.strictObject({
  start_date: date,
  end_date: date,
  baseline_no: version,
  scenario_id: id,
  scenario_version: version,
})
export const incrementCard = header.extend({
  ...period.shape,
  program_id: id,
  name,
  scenario_name: z.string(),
  plan_id: id,
  can_manage: z.boolean(),
})
const estimate = z.number().nonnegative().nullable()
export const scheduledEpic = z.strictObject({
  issue_id: id,
  team_id: id.nullable(),
  start_date: date.nullable(),
  due_date: date.nullable(),
  included: z.boolean(),
  points: estimate,
  seconds: estimate,
})
const epic = scheduledEpic.extend({
  key: z.string(),
  summary: z.string(),
  team_name: z.string().nullable(),
  ready: z.boolean(),
  done: z.boolean(),
  blocked: z.boolean(),
  blockers: z.array(issueRef),
})
const decision = z.enum(['CONFIRMED', 'DECLINED'])
const note = discoveryText(2000)
export const teamAnswer = z.strictObject({ team_id: id, decision, note: note.optional() })
export const commitment = header.extend({
  team: named,
  baseline_no: version,
  scenario_version: version,
  state: z.enum(['PENDING', 'CONFIRMED', 'DECLINED']),
  decided_by: person.nullable(),
  decided_at: dateTime.nullable(),
  note: note.nullable(),
  can_decide: z.boolean(),
  epic_ids: z.array(id),
})
export const increment = incrementCard.extend({ epics: z.array(epic), commitments: z.array(commitment) })
export const baseline = period.extend({
  id,
  created_at: dateTime,
  author: person,
  epics: z.array(
    scheduledEpic.extend({
      key: z.string(),
      summary: z.string(),
      team_name: z.string().nullable(),
    }),
  ),
})
export const answerRecord = z.strictObject({
  id,
  team: named,
  decision,
  author: person,
  decided_at: dateTime,
  note: note.nullable(),
  baseline_no: version,
})
export const portfolioReceipt = header
export type ProgramInput = z.infer<typeof programInput>
export type ProgramEdit = z.infer<typeof programEdit>
export type Program = z.infer<typeof program>
export type ProgramsQuery = z.infer<typeof programsQuery>
export type IncrementInput = z.infer<typeof incrementInput>
export type PeriodInput = z.infer<typeof periodInput>
export type IncrementQuery = z.infer<typeof incrementQuery>
export type IncrementCard = z.infer<typeof incrementCard>
export type Increment = z.infer<typeof increment>
export type ScheduledEpic = z.infer<typeof scheduledEpic>
export type TeamAnswer = z.infer<typeof teamAnswer>
export type Commitment = z.infer<typeof commitment>
export type Baseline = z.infer<typeof baseline>
export type AnswerRecord = z.infer<typeof answerRecord>
export type PortfolioReceipt = z.infer<typeof portfolioReceipt>
