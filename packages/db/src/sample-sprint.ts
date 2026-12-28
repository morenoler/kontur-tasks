import { createIssue } from '../../domain/src/issues.js'
import { getIssue } from '../../domain/src/issue-read.js'
import { changeMembers } from '../../domain/src/sprint-members.js'
import { createSprint, startSprint } from '../../domain/src/sprint-write.js'
import { listTransitions, transitionIssue } from '../../domain/src/transitions.js'
import type { Workspace } from './sample-workspace.js'

const dates = { starts_at: '2026-12-21T06:00:00Z', ends_at: '2027-01-04T06:00:00Z' }
const backlog = [
  ['Выбрать пункт выдачи на карте', 5, 1],
  ['Показывать срок хранения заказа', 3, 0],
  ['Исправить сумму при изменении количества', 2, 1],
  ['Сохранить адрес для следующего заказа', 3, 0],
  ['Сравнить варианты доставки', 5, null],
] as const

export async function prepareSprint({ tx, ctx, project, board, ids }: Workspace) {
  const story = project.types.find((t) => t.code === 'STORY')!
  const bug = project.types.find((t) => t.code === 'BUG')!
  for (const [index, [summary, points, user]] of backlog.entries()) {
    await createIssue(
      tx,
      ctx,
      project.id,
      {
        type_id: index === 2 ? bug.id : story.id,
        summary,
        points,
        ...(user !== null ? { assignee_id: ids.people[user]!.id } : {}),
      },
      { id: ids.issue(index + 1), at: new Date('2026-12-11T09:00:00Z') },
    )
  }
  const plan = await createSprint(tx, ctx, {
    board_id: board,
    name: 'Оформление заказа',
    goal: 'Дать покупателю выбрать место и время получения',
    ...dates,
  })
  const { sprint } = await changeMembers(
    tx,
    ctx,
    plan.id,
    { add_ids: [1, 2, 3].map(ids.issue), remove_ids: [] },
    plan.version,
  )
  await startSprint(tx, ctx, plan.id, dates, sprint.version)
  const next = await createSprint(tx, ctx, {
    board_id: board,
    name: 'Повторный заказ',
    goal: 'Сократить ввод адреса',
    starts_at: '2027-01-04T06:00:00Z',
    ends_at: '2027-01-18T06:00:00Z',
  })
  await changeMembers(tx, ctx, next.id, { add_ids: [ids.issue(4)], remove_ids: [] }, next.version)
  for (const [n, steps] of [
    [1, ['DOING']],
    [3, ['DOING', 'REVIEW']],
  ] as const) {
    let issue = await getIssue(tx, ctx, { id: ids.issue(n) })
    for (const to of steps) {
      const transitions = await listTransitions(tx, ctx, issue.id)
      const move = transitions.data.find((t) => t.to_status.code === to)
      if (!move) throw new Error('Missing sprint transition')
      issue = await transitionIssue(tx, ctx, issue.id, { transition_id: move.id, fields: {} }, issue.version)
    }
  }
}
