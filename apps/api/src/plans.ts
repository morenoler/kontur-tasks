import type {
  AllocationImport,
  ApplyInput,
  CreateInitiative,
  CreatePlan,
  CreateScenario,
  ScenarioPatch,
  ScheduleInput,
} from '../../../packages/contracts/src/plans.js'
import {
  accessPlan,
  accessScenario,
  getPlan,
  listPlans,
  planOptions,
} from '../../../packages/domain/src/plan-access.js'
import { getScenario } from '../../../packages/domain/src/plan-read.js'
import { applyScenario, previewApply } from '../../../packages/domain/src/plan-apply.js'
import { recalculate } from '../../../packages/domain/src/plan-recalculate.js'
import {
  addInitiative,
  createPlan,
  createScenario,
  importScenarioAllocations,
  patchScenario,
} from '../../../packages/domain/src/plans.js'
import { internalMember } from '../../../packages/domain/src/teams.js'
import type { Routes, TenantContext } from './http.js'

const planWriter = ({ tx, actor, params }: TenantContext) => accessPlan(tx, actor, params.id!, true)
const scenarioWriter = ({ tx, actor, params }: TenantContext) => accessScenario(tx, actor, params.id!, true)
export function registerPlans(routes: Routes) {
  routes.tenant('plan.options', ({ tx, actor }) => planOptions(tx, actor))
  routes.tenant('plan.list', ({ tx, actor, secret, query }) =>
    listPlans(tx, actor, secret, query as { limit?: number; cursor?: string }),
  )
  routes.tenant('plan.get', ({ tx, actor, params }) => getPlan(tx, actor, params.id!))
  routes.tenant(
    'plan.create',
    ({ tx, actor, body }) => createPlan(tx, actor, body as CreatePlan),
    ({ actor }) => internalMember(actor),
  )
  routes.tenant(
    'plan.initiative',
    ({ tx, actor, params, body, version }) =>
      addInitiative(tx, actor, params.id!, body as CreateInitiative, version),
    planWriter,
  )
  routes.tenant(
    'scenario.create',
    ({ tx, actor, params, body, version }) =>
      createScenario(tx, actor, params.id!, body as CreateScenario, version),
    planWriter,
  )
  routes.tenant('scenario.get', ({ tx, actor, params, query }) =>
    getScenario(tx, actor, params.id!, (query as { compare_to?: string }).compare_to),
  )
  routes.tenant(
    'scenario.patch',
    ({ tx, actor, params, body, version }) =>
      patchScenario(tx, actor, params.id!, body as ScenarioPatch, version),
    scenarioWriter,
  )
  routes.tenant(
    'scenario.schedule',
    ({ tx, actor, params, body, version }) =>
      recalculate(tx, actor, params.id!, body as ScheduleInput, version),
    scenarioWriter,
  )
  routes.tenant(
    'scenario.import',
    ({ tx, actor, params, body, version }) =>
      importScenarioAllocations(tx, actor, params.id!, body as AllocationImport, version),
    scenarioWriter,
  )
  routes.tenant(
    'scenario.checkApply',
    ({ tx, actor, params, body, version }) =>
      previewApply(tx, actor, params.id!, body as ApplyInput, version),
    scenarioWriter,
  )
  routes.tenant(
    'scenario.apply',
    ({ tx, actor, params, body, version }) =>
      applyScenario(tx, actor, params.id!, body as ApplyInput, version),
    scenarioWriter,
  )
}
