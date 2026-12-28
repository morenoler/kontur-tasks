import type { TestContext } from 'node:test'
import type { Goal, Team } from '../../packages/contracts/src/goals.js'
import type { Plan, Scenario, PlanChange } from '../../packages/contracts/src/plans.js'
import type {
  Increment,
  PortfolioReceipt,
  PeriodInput,
  TeamAnswer,
} from '../../packages/contracts/src/portfolio-model.js'
import { smoke, type Browser } from './api.js'
import { project, setup } from './sprints.js'
import { call, post, patch, put } from './service-wire.js'

export const periods = '/portfolio/increments'
export const programs = '/portfolio/programs'
export const season = { start_date: '2027-01-01', end_date: '2027-03-31' }
export const schedule = { start_date: '2027-01-02', due_date: '2027-01-22' }
export const planGrant = (user_id: string) => ({
  subject: { user_id },
  effect: 'ALLOW',
  action: 'plan.manage',
})
export const periodPath = (id: string) => periods + '/' + id
export const programPath = (id: string) => programs + '/' + id
export const getPeriod = (user: Browser, id: string) => call<Increment>(user, periodPath(id))
export const grantPlan = (user: Browser, grants: unknown[], version = 1) =>
  call(user, project + '/permission-scheme', put({ bindings: [], grants }, version))
export const respond = (
  user: Browser,
  period: string,
  team_id: string,
  version = 1,
  decision: TeamAnswer['decision'] = 'CONFIRMED',
  note?: string,
) =>
  call<PortfolioReceipt>(
    user,
    periodPath(period) + '/commitments',
    post({ team_id, decision, note }, version),
  )

export async function portfolioFixture(t: TestContext, limited = false) {
  const f = await setup(t)
  const { anna, ivan, board, add, make, epic } = f
  const board2 = await make({ name: 'Витрина' })
  const aTeam = await call<Team>(anna, '/teams', post({ name: 'Доставка', board_id: board }), 201)
  const bTeam = await call<Team>(ivan, '/teams', post({ name: 'Витрина', board_id: board2 }), 201)
  const goal = await call<Goal>(anna, '/goals', post({ name: 'Рост продаж', ...season }), 201)
  const level = limited
    ? await call<{ id: string }>(
        anna,
        project + '/security-levels',
        post({ name: 'Руководство', members: [{ role: 'project_admin' }] }),
        201,
      )
    : null
  const hidden = level ? { security_level_id: level.id } : {}
  const a = await add('Доставка курьером', 3, { type_id: epic, ...schedule, ...hidden })
  const b = await add('Сохранённые адреса', 5, { type_id: epic, ...schedule })
  const c = await add('Оплата частями', 2, { type_id: epic, ...schedule })
  const dependency = await add('Закрытый анализ', 2, hidden)
  await call(
    anna,
    '/issues/' + dependency.id + '/links',
    post({ kind: 'BLOCKS', target_id: b.id }, dependency.version),
    201,
  )
  await grantPlan(anna, [planGrant(smoke.anna)])
  const plan = await call<Plan>(
    anna,
    '/plans',
    post({
      ...season,
      name: 'Продажи',
      timezone: 'Europe/Moscow',
      sources: [{ source_type: 'PROJECT', source_id: f.info.id }],
    }),
    201,
  )
  const scenarioPath = '/scenarios/' + plan.scenarios[0]!.id
  const adjust = (changes: PlanChange[], version: number) =>
    call<Scenario>(anna, scenarioPath, patch({ changes }, version))
  const selected = await adjust(
    [
      { issue_id: a.id, team_id: aTeam.id },
      { issue_id: b.id, team_id: bTeam.id },
      { issue_id: c.id, team_id: aTeam.id },
    ],
    plan.scenarios[0]!.version,
  )
  const programInput = { name: 'Покупка', goal_id: goal.id, manager_id: smoke.anna }
  const program = await call<PortfolioReceipt>(anna, programs, post(programInput), 201)
  const periodInput: PeriodInput = {
    ...season,
    name: 'Первый квартал',
    scenario_id: selected.id,
    scenario_version: selected.version,
    epic_ids: [a.id, b.id],
  }
  const create = (overrides: Partial<PeriodInput> = {}) =>
    call<PortfolioReceipt>(anna, periods, post({ ...periodInput, program_id: program.id, ...overrides }), 201)
  return {
    ...f,
    board2,
    aTeam,
    bTeam,
    a,
    b,
    c,
    dependency,
    goal,
    plan,
    scenarioPath,
    adjust,
    selected,
    programInput,
    program,
    periodInput,
    create,
  }
}
