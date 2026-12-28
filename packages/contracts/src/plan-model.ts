import { z } from 'zod'
import { id, version, dateTime } from './base.js'
import { allocationKinds, planColumns, planSources, planUnits, planWarnings } from './plan-options.js'

const name = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !value.includes('\0'))
const date = z.iso.date().refine((value) => !value.startsWith('0000-'))
const quantity = z
  .number()
  .nonnegative()
  .max(9999999999.99)
  .refine((value) => Number(value.toFixed(2)) === value)
const unique = (values: unknown[]) => new Set(values).size === values.length
const ids = z.array(id).max(10000).refine(unique)
const project = z.strictObject({
  id,
  name: z.string(),
  key: z.string(),
  can_manage: z.boolean(),
  can_edit: z.boolean(),
})
const named = z.strictObject({ id, name: z.string() })
const board = named.extend({
  home_project_id: id,
  project_id: id.nullable(),
  filter_id: id.nullable(),
  kind: z.enum(['SCRUM', 'KANBAN', 'BASIC']),
})
const team = named.extend({ board_id: id.nullable() })
const sprint = named.extend({ board_id: id, starts_at: dateTime, ends_at: dateTime })
const release = named.extend({ project_id: id, target_date: date.nullable() })

export const planOptions = z.strictObject({
  projects: z.array(project),
  boards: z.array(board),
  filters: z.array(named),
  teams: z.array(team),
  sprints: z.array(sprint),
  users: z.array(named),
  releases: z.array(release),
  teams_enabled: z.boolean(),
})
export const source = z.strictObject({ source_type: z.enum(planSources), source_id: id })
export const createPlan = z.strictObject({
  name,
  start_date: date,
  end_date: date,
  timezone: z.string().min(1).max(80),
  sources: z.array(source).min(1).max(50),
})
export const createScenario = z.strictObject({ name, source_scenario_id: id.optional() })
export const createInitiative = z.strictObject({ project_id: id, name })
export const initiative = createInitiative.extend({ id })
export const scenarioRef = z.strictObject({ id, name, version, snapshot_at: dateTime })
export const plan = createPlan.extend({
  project_ids: ids.optional(),
  id,
  version,
  can_manage: z.boolean(),
  scenarios: z.array(scenarioRef),
})
export const planView = z.strictObject({
  start_date: date,
  end_date: date,
  levels: z.array(z.int().min(-1).max(2)).min(1).max(4).refine(unique),
  columns: z.array(z.enum(planColumns)).min(1).max(planColumns.length).refine(unique),
  group_by_team: z.boolean(),
})
const dates = z.strictObject({ start_date: date.nullable(), due_date: date.nullable() })
export const planValues = dates.extend({
  included: z.boolean(),
  team_id: id.nullable(),
  initiative_id: id.nullable(),
})
export const planChange = planValues.partial().extend({ issue_id: id })
export const boundary = dates.extend({ issue_id: id, key: z.string(), summary: z.string(), version })
export const planIssue = planValues.extend({
  issue_id: id,
  project_id: id,
  key: z.string(),
  summary: z.string(),
  level: z.int().min(-1).max(1),
  parent_id: id.nullable(),
  priority: z.string(),
  done: z.boolean(),
  points: quantity.nullable(),
  seconds: z.int().nonnegative().nullable(),
  team_ids: ids,
  version,
  base_version: version,
  base_values: planValues,
  current_values: planValues,
  stale: z.boolean(),
  can_edit: z.boolean(),
  can_apply: z.boolean(),
})
export const capacity = z.strictObject({
  team_id: id,
  board_id: id,
  sprint_id: id.nullable().optional(),
  period_start: date,
  period_end: date,
  unit: z.enum(planUnits),
  capacity: quantity,
})
export const load = capacity.extend({
  issue_ids: ids,
  used: z.number().nonnegative(),
  ratio: z.number().nonnegative().nullable(),
  no_resource: z.boolean(),
  unestimated: z.int().nonnegative(),
})
const work = z.strictObject({
  user_id: id,
  week_start: date,
  issue_id: id.nullable(),
  kind: z.enum(allocationKinds),
})
export const allocation = work.extend({ seconds: z.int().nonnegative().max(2147483647) })
export const allocationInput = work.extend({
  issue_id: id.nullable().optional(),
  seconds: z.int().nonnegative().max(2147483647).optional(),
  percent: quantity.optional(),
  days: quantity.optional(),
})
const personWeek = z.strictObject({
  user_id: id,
  week_start: date,
  seconds: z.int().nonnegative(),
  ratio: z.number().nonnegative(),
  overload: z.boolean(),
})
const workWeek = z.strictObject({
  issue_id: id.nullable(),
  week_start: date,
  kind: z.enum(allocationKinds),
  seconds: z.int().nonnegative(),
})
export const planRelease = z.strictObject({
  id: id.optional(),
  name,
  target_date: date.nullable(),
  release_ids: z.array(id).min(1).max(500).refine(unique),
})
export const scenarioPatch = z
  .strictObject({
    name: name.optional(),
    view: planView.optional(),
    changes: z.array(planChange).max(10000).optional(),
    capacities: z.array(capacity).max(2000).optional(),
    allocations: z.array(allocationInput).max(10000).optional(),
    releases: z.array(planRelease).max(500).optional(),
  })
  .refine((value) => Object.keys(value).length > 0)
export const scheduleInput = z.strictObject({ locked_issue_ids: ids })
const allocationCsv = z.string().min(1).max(1000000)
export const allocationImport = z.discriminatedUnion('dry_run', [
  z.strictObject({ csv: allocationCsv, dry_run: z.literal(true), include_preview: z.boolean().optional() }),
  z.strictObject({ csv: allocationCsv, dry_run: z.literal(false) }),
])
export const allocationResult = z.strictObject({
  valid: z.boolean(),
  applied: z.boolean(),
  version,
  count: z.int().nonnegative(),
  preview: z.array(allocation).max(10000).optional(),
  errors: z.array(z.strictObject({ row: z.int().positive(), field: z.string(), code: z.string() })),
})
export const applyInput = z.strictObject({ issue_ids: ids.refine((value) => value.length > 0) })
export const applyPreview = z.strictObject({
  version,
  changes: z
    .array(
      z.strictObject({
        issue_id: id,
        version,
        fields: z
          .array(z.enum(['start_date', 'due_date', 'initiative_id']))
          .min(1)
          .max(3),
      }),
    )
    .min(1)
    .max(10000),
})
export const applyResult = z.strictObject({
  version,
  applied: z.array(z.strictObject({ issue_id: id, version })),
})
const dependency = z.strictObject({
  source_id: id,
  target_id: id,
  state: z.enum(['OK', 'INCOMPLETE', 'VIOLATION']),
})
export const warning = z.strictObject({
  code: z.enum(planWarnings),
  issue_id: id.optional(),
  related_id: id.optional(),
  team_id: id.optional(),
  user_id: id.optional(),
  period_start: date.optional(),
})
export const comparison = z.strictObject({
  scenario_id: id,
  baseline: scenarioRef
    .omit({ id: true })
    .extend({
      plan_id: id,
      plan_name: name,
      timezone: createPlan.shape.timezone,
      incomplete: z.boolean(),
      initiatives: z.array(initiative),
      references: z.array(planIssue.pick({ issue_id: true, key: true, summary: true })),
    })
    .optional(),
  changes: z.array(
    z.strictObject({
      issue_id: id,
      key: z.string(),
      summary: z.string(),
      before: planValues.nullable(),
      after: planValues.nullable(),
    }),
  ),
  loads_before: z.array(load),
  people_before: z.array(personWeek),
  risks_added: z.array(warning),
  risks_removed: z.array(warning),
})
export const scenario = scenarioRef.extend({
  plan_id: id,
  can_manage: z.boolean(),
  view: planView,
  issues: z.array(planIssue),
  initiatives: z.array(initiative),
  ancestors: z.array(
    planIssue.pick({
      issue_id: true,
      key: true,
      summary: true,
      level: true,
      parent_id: true,
      initiative_id: true,
    }),
  ),
  external: z.array(boundary),
  dependencies: z.array(dependency),
  incomplete: z.boolean(),
  warnings: z.array(warning),
  skipped: z.array(warning),
  capacities: z.array(capacity),
  loads: z.array(load),
  allocations: z.array(allocation),
  people: z.array(personWeek),
  work: z.array(workWeek),
  releases: z.array(planRelease.extend({ id })),
  comparison: comparison.nullable(),
})

export type PlanOptions = z.infer<typeof planOptions>
export type Plan = z.infer<typeof plan>
export type PlanSource = z.infer<typeof source>
export type PlanView = z.infer<typeof planView>
export type CreatePlan = z.infer<typeof createPlan>
export type CreateScenario = z.infer<typeof createScenario>
export type CreateInitiative = z.infer<typeof createInitiative>
export type Initiative = z.infer<typeof initiative>
export type Scenario = z.infer<typeof scenario>
export type ScenarioPatch = z.infer<typeof scenarioPatch>
export type ScheduleInput = z.infer<typeof scheduleInput>
export type AllocationImport = z.infer<typeof allocationImport>
export type AllocationResult = z.infer<typeof allocationResult>
export type ApplyInput = z.infer<typeof applyInput>
export type ApplyPreview = z.infer<typeof applyPreview>
export type ApplyResult = z.infer<typeof applyResult>
export type PlanIssue = z.infer<typeof planIssue>
export type PlanValues = z.infer<typeof planValues>
export type PlanChange = z.infer<typeof planChange>
export type PlanCapacity = z.infer<typeof capacity>
export type TeamLoad = z.infer<typeof load>
export type PlanAllocation = z.infer<typeof allocation>
export type AllocationInput = z.infer<typeof allocationInput>
export type PlanRelease = z.infer<typeof planRelease>
export type PlanWarning = z.infer<typeof warning>
export type PlanComparison = z.infer<typeof comparison>
