import { boardInput } from '../../contracts/src/boards.js'
import { writeBoard } from '../../domain/src/board-settings.js'
import { saveGoal } from '../../domain/src/goals.js'
import { createIssue } from '../../domain/src/issues.js'
import { createPlan, patchScenario } from '../../domain/src/plans.js'
import { publishPolicy } from '../../domain/src/policy.js'
import { createProgram } from '../../domain/src/portfolio-programs.js'
import { savePeriod, answerCommitment } from '../../domain/src/portfolio-write.js'
import { saveTeam } from '../../domain/src/teams.js'
import type { Workspace } from './sample-workspace.js'

const season = { start_date: '2027-01-01', end_date: '2027-03-31' }
const work = [
  { summary: 'Доставка в выбранный час', points: 8, start_date: '2027-01-11', due_date: '2027-02-05' },
  { summary: 'Свободные интервалы в корзине', points: 5, start_date: '2027-02-08', due_date: '2027-02-26' },
] as const

export async function preparePortfolio({ tx, ctx, project, board, person, ids }: Workspace) {
  const second = await writeBoard(
    tx,
    ctx,
    boardInput.parse({
      name: 'Витрина магазина',
      project_id: project.id,
      kind: 'SCRUM',
      columns: ['TODO', 'IN_PROGRESS', 'DONE'].map((category, i) => ({
        name: ['В очереди', 'В работе', 'Готово'][i],
        status_ids: project.statuses.filter((s) => s.category === category).map((s) => s.id),
      })),
    }),
  )
  const dispatch = await saveTeam(tx, await person(1), { name: 'Логистика', board_id: board })
  const store = await saveTeam(tx, await person(2), { name: 'Витрина', board_id: second.id })
  const goal = await saveGoal(tx, ctx, { name: 'Сократить ожидание курьера', ...season })
  const epic = project.types.find((t) => t.level === 1)!
  for (const [i, item] of work.entries()) {
    await createIssue(
      tx,
      ctx,
      project.id,
      { ...item, type_id: epic.id, assignee_id: ids.people[i + 1]!.id },
      { id: ids.issue(i + 1), at: new Date('2026-12-11T09:00:00Z') },
    )
  }
  await publishPolicy(tx, ctx, project.id, 1, {
    bindings: [],
    grants: [{ subject: { user_id: ctx.user_id }, effect: 'ALLOW', action: 'plan.manage' }],
  })
  const lead = await person(0)
  const plan = await createPlan(tx, lead, {
    ...season,
    name: 'Интервалы доставки',
    timezone: 'Europe/Moscow',
    sources: [{ source_type: 'PROJECT', source_id: project.id }],
  })
  const version = plan.scenarios[0]!
  const scenario = await patchScenario(
    tx,
    lead,
    version.id,
    {
      changes: [
        { issue_id: ids.issue(1), team_id: dispatch.id },
        { issue_id: ids.issue(2), team_id: store.id },
      ],
    },
    version.version,
  )
  const program = await createProgram(tx, lead, {
    name: 'Точная доставка',
    goal_id: goal.id,
    manager_id: ctx.user_id,
  })
  const period = await savePeriod(
    tx,
    lead,
    {
      ...season,
      name: 'Первый квартал',
      scenario_id: scenario.id,
      scenario_version: scenario.version,
      epic_ids: [ids.issue(1), ids.issue(2)],
    },
    program.id,
  )
  await answerCommitment(
    tx,
    await person(1),
    period.id,
    { team_id: dispatch.id, decision: 'CONFIRMED', note: 'Команда согласовала сроки доставки.' },
    1,
  )
}
