import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type {
  AllocationImport,
  AllocationResult,
  CreateInitiative,
  CreatePlan,
  CreateScenario,
  PlanView,
  ScenarioPatch,
} from '../../contracts/src/plan-model.js'
import { planColumns, planLevels } from '../../contracts/src/plan-options.js'
import type { Context } from './context.js'
import { Problem, checkVersion, invalid } from './errors.js'
import {
  accessPlan,
  accessScenario,
  getPlan,
  planOptions,
  sourcesOf,
  type PlanAccess,
} from './plan-access.js'
import { checkHorizon } from './plan-capacity.js'
import { collectSources, liveIssues } from './plan-sources.js'
import { freeze, patchIssues, saveSnapshot, stateFor, writeDeltas } from './plan-snapshots.js'
import { advance, editScenario, planEvent } from './plan-commands.js'
import {
  allocationScope,
  readResources,
  saveAllocations,
  saveLimits,
  saveReleases,
} from './plan-resources.js'
import { importAllocations, previewAllocations } from './plan-allocations.js'
import { showScenario } from './plan-read.js'

function initialView(plan: Pick<CreatePlan, 'start_date' | 'end_date'>): PlanView {
  return {
    start_date: plan.start_date,
    end_date: plan.end_date,
    levels: [...planLevels],
    columns: [...planColumns],
    group_by_team: false,
  }
}
export async function createPlan(tx: Tx, ctx: Context, input: CreatePlan) {
  checkHorizon(input)
  const { sources, ...details } = input
  const options = await planOptions(tx, ctx)
  const at = new Date()
  const { project_ids, issue_ids } = await collectSources(tx, ctx, sources, options, at)
  const live = await liveIssues(tx, ctx, issue_ids, project_ids, options, at)
  const tenant_id = ctx.tenant_id
  const plan = await tx
    .insertInto('plans')
    .values({ ...details, tenant_id, author_id: ctx.user_id })
    .returningAll()
    .executeTakeFirstOrThrow()
  const plan_id = plan.id
  await tx
    .insertInto('plan_sources')
    .values(sources.map((source) => ({ ...source, plan_id, tenant_id })))
    .execute()
  await tx
    .insertInto('plan_projects')
    .values(project_ids.map((project_id) => ({ project_id, plan_id, tenant_id })))
    .execute()
  const snapshot = await saveSnapshot(tx, ctx, plan_id, sources, at, freeze(live))
  const scenario = await tx
    .insertInto('plan_scenarios')
    .values({
      tenant_id,
      plan_id,
      ...snapshot,
      name: ctx.locale.startsWith('en') ? 'Baseline' : 'Исходный вариант',
      view_settings: initialView(input),
    })
    .returningAll()
    .executeTakeFirstOrThrow()
  await planEvent(tx, ctx, 'plan', plan, 'created')
  await planEvent(tx, ctx, 'scenario', scenario, 'created')
  return getPlan(tx, ctx, plan_id)
}

async function changePlan(tx: Tx, ctx: Context, plan: PlanAccess, event: string) {
  const next = await tx
    .updateTable('plans')
    .where('id', '=', plan.id)
    .set({ version: sql<string>`version+1`, updated_at: new Date() })
    .returningAll()
    .executeTakeFirstOrThrow()
  await planEvent(tx, ctx, 'plan', next, event)
}
export async function addInitiative(
  tx: Tx,
  ctx: Context,
  id: string,
  input: CreateInitiative,
  version?: number,
) {
  const plan = await accessPlan(tx, ctx, id, true, true)
  checkVersion(plan.version, version)
  if (!plan.project_ids.includes(input.project_id)) throw new Problem('NOT_FOUND')
  const row = await tx
    .insertInto('portfolio_initiatives')
    .values({ tenant_id: ctx.tenant_id, ...input })
    .returning(['id', 'project_id', 'name'])
    .executeTakeFirstOrThrow()
  await changePlan(tx, ctx, plan, 'initiative_added')
  return row
}

export async function createScenario(
  tx: Tx,
  ctx: Context,
  plan_id: string,
  input: CreateScenario,
  version?: number,
) {
  const plan = await accessPlan(tx, ctx, plan_id, true, true)
  checkVersion(plan.version, version)
  const tenant_id = ctx.tenant_id
  let scenario
  if (input.source_scenario_id) {
    const access = await accessScenario(tx, ctx, input.source_scenario_id, true, true)
    if (access.plan.id !== plan_id) throw new Problem('NOT_FOUND')
    const state = await stateFor(tx, ctx, access)
    const resources = await readResources(tx, state)
    if (
      state.base.size !== state.live.visible.size ||
      resources.partialLimits ||
      resources.partialEntries ||
      resources.partialReleases
    )
      throw new Problem('FORBIDDEN')
    const { snapshot_id, snapshot_at, view_settings, skipped } = access.scenario
    scenario = await tx
      .insertInto('plan_scenarios')
      .values({
        tenant_id,
        plan_id,
        name: input.name,
        snapshot_id,
        snapshot_at,
        view_settings,
        skipped: JSON.stringify(skipped),
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    await writeDeltas(tx, ctx, scenario.id, snapshot_id, state.base, state.proposals)
    const copy = { ...state, scenario }
    if (resources.capacities.length) await saveLimits(tx, ctx, copy, resources.capacities)
    if (resources.allocations.length) await saveAllocations(tx, ctx, scenario.id, resources.allocations)
    if (resources.releases.length)
      await saveReleases(
        tx,
        ctx,
        copy,
        resources.releases.map((r) => ({ ...r, id: undefined })),
      )
  } else {
    const options = await planOptions(tx, ctx)
    const sources = await sourcesOf(tx, plan_id),
      at = new Date()
    const { project_ids, issue_ids } = await collectSources(tx, ctx, sources, options, at)
    if (project_ids.some((p) => !plan.project_ids.includes(p))) invalid('sources', 'OUTSIDE_PLAN')
    const live = await liveIssues(tx, ctx, issue_ids, plan.project_ids, options, at)
    const snapshot = await saveSnapshot(tx, ctx, plan_id, sources, at, freeze(live))
    scenario = await tx
      .insertInto('plan_scenarios')
      .values({ tenant_id, plan_id, name: input.name, ...snapshot, view_settings: initialView(plan) })
      .returningAll()
      .executeTakeFirstOrThrow()
  }
  await changePlan(tx, ctx, plan, 'scenario_added')
  await planEvent(tx, ctx, 'scenario', scenario, 'created')
  return showScenario(tx, ctx, { plan, scenario })
}

export async function patchScenario(
  tx: Tx,
  ctx: Context,
  id: string,
  input: ScenarioPatch,
  version?: number,
) {
  const state = await editScenario(tx, ctx, id, version)
  const { view, name, changes, allocations, capacities, releases } = input
  if (
    view &&
    (view.start_date > view.end_date ||
      view.start_date < state.plan.start_date ||
      view.end_date > state.plan.end_date)
  )
    invalid('view', 'OUTSIDE_PLAN')
  if (changes) patchIssues(state, changes)
  const resources = await readResources(tx, state)
  if (
    (allocations && resources.partialEntries) ||
    (releases && resources.partialReleases) ||
    (capacities && resources.partialLimits)
  )
    throw new Problem('FORBIDDEN')
  if (allocations) {
    const review = previewAllocations(allocations, allocationScope(state))
    if (review.errors.length)
      throw new Problem(
        'VALIDATION_ERROR',
        review.errors.map((e) => ({
          field: 'allocations.' + e.row + '.' + e.field,
          code: e.code,
          position: e.row,
        })),
      )
    await saveAllocations(tx, ctx, id, review.allocations)
  }
  if (capacities) await saveLimits(tx, ctx, state, capacities)
  if (releases) await saveReleases(tx, ctx, state, releases)
  const next = await advance(tx, ctx, state, 'updated', {
    view,
    name,
    rewrite: !!changes,
    skipped: changes || capacities ? [] : undefined,
  })
  return showScenario(tx, ctx, next)
}
export async function importScenarioAllocations(
  tx: Tx,
  ctx: Context,
  id: string,
  input: AllocationImport,
  version?: number,
): Promise<AllocationResult> {
  const state = await editScenario(tx, ctx, id, version)
  if ((await readResources(tx, state)).partialEntries) throw new Problem('FORBIDDEN')
  const { allocations, errors } = importAllocations(input.csv, allocationScope(state))
  const valid = !errors.length,
    applied = valid && !input.dry_run
  let current = Number(state.scenario.version)
  if (applied) {
    await saveAllocations(tx, ctx, id, allocations)
    current = Number((await advance(tx, ctx, state, 'allocations_imported')).scenario.version)
  }
  // Only echo a complete, validated set to an explicit preview request.
  const preview = valid && input.dry_run && input.include_preview ? { preview: allocations } : {}
  return { valid, applied, version: current, count: allocations.length, errors, ...preview }
}
