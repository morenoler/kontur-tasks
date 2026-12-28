import { expect, type Page } from '@playwright/test'
import type { Plan, Scenario } from '../../packages/contracts/src/plans.js'
import type { Goal, Team } from '../../packages/contracts/src/goals.js'
import type { PortfolioReceipt, Increment } from '../../packages/contracts/src/portfolio-model.js'
import { btn, setup } from './m3-analytics-helpers.js'
import { action, field } from './m6-discovery-helpers.js'

export const season = { start_date: '2027-01-01', end_date: '2027-03-31' }
export const programs = '/portfolio/programs'
export const periods = '/portfolio/increments'
export async function preparePortfolio(page: Page, prefix: string) {
  const f = await setup(page, prefix)
  const { call, key, me, project, create } = f
  const second = await call<{ id: string }>('/boards', 'POST', {
    name: 'Мобильная разработка ' + key,
    kind: 'SCRUM',
    project_id: project.id,
    columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((name) => ({
      name,
      status_ids: project.statuses.filter((s) => s.category === name).map((s) => s.id),
    })),
  })
  const firstTeam = await call<Team>('/teams', 'POST', { name: 'Заказы ' + key, board_id: project.board_id })
  const secondTeam = await call<Team>('/teams', 'POST', { name: 'Доставка ' + key, board_id: second.id })
  const goal = await call<Goal>('/goals', 'POST', { name: 'Ускорить доставку ' + key, ...season })
  const epic = {
    type_id: project.types.find((t) => t.level === 1)!.id,
    start_date: '2027-01-11',
    due_date: '2027-02-02',
  }
  const a = await create('Быстрый заказ', { ...epic, points: 3 })
  const b = await create('Карта доставки', { ...epic, points: 5 })
  const blocker = await create('Согласовать тарифы')
  await call('/issues/' + blocker.id + '/links', 'POST', { kind: 'BLOCKS', target_id: b.id }, blocker.version)
  await call(
    '/projects/' + project.id + '/permission-scheme',
    'PUT',
    {
      bindings: [],
      grants: [{ subject: { user_id: me.user.id }, effect: 'ALLOW', action: 'plan.manage' }],
    },
    1,
  )
  const plan = await call<Plan>('/plans', 'POST', {
    ...season,
    name: 'План ' + key,
    timezone: 'Europe/Moscow',
    sources: [{ source_type: 'PROJECT', source_id: project.id }],
  })
  const path = '/scenarios/' + plan.scenarios[0]!.id
  const scenario = await call<Scenario>(
    path,
    'PATCH',
    {
      changes: [
        { issue_id: a.id, team_id: firstTeam.id },
        { issue_id: b.id, team_id: secondTeam.id },
      ],
    },
    plan.scenarios[0]!.version,
  )
  const title = 'Новая доставка ' + key
  const period = 'Пилотный запуск ' + key
  const createPeriod = async () => {
    const program = await call<PortfolioReceipt>(programs, 'POST', {
      name: title,
      goal_id: goal.id,
      manager_id: me.user.id,
    })
    const item = await call<PortfolioReceipt>(periods, 'POST', {
      ...season,
      name: period,
      program_id: program.id,
      scenario_id: scenario.id,
      scenario_version: scenario.version,
      epic_ids: [a.id, b.id],
    })
    await page.goto('/t/north/portfolio/' + program.id + '?increment=' + item.id)
    await expect(page.getByRole('heading', { name: period })).toBeVisible()
    return { item, program }
  }
  const dialog = page.getByRole('dialog')
  async function decide(id: string, team: Team, note: string, agree = true) {
    const card = page.getByRole('article', { name: team.name })
    await btn(card, 'Дать ответ').click()
    await dialog.getByRole('radio', { name: agree ? 'Подтвердить объём и сроки' : 'Отклонить план' }).check()
    await field(dialog, 'Комментарий к решению').fill(note)
    await action(page, btn(dialog, 'Записать решение'), 'POST', periods + '/' + id + '/commitments')
    await expect(dialog).toHaveCount(0)
    await expect(card.getByText(note, { exact: true })).toBeVisible()
  }
  const read = (id: string) => call<Increment>(periods + '/' + id)
  return {
    ...f,
    goal,
    firstTeam,
    secondTeam,
    a,
    b,
    blocker,
    plan,
    path,
    scenario,
    dialog,
    title,
    period,
    decide,
    createPeriod,
    read,
  }
}
