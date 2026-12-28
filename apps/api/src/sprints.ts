import type {
  SprintComplete,
  SprintCreate,
  SprintDates,
  SprintEdit,
  SprintMembers,
  SprintQuery,
} from '../../../packages/contracts/src/sprints.js'
import { completeSprint, completion } from '../../../packages/domain/src/sprint-complete.js'
import { authorizeSprint, manageSprintBoard } from '../../../packages/domain/src/sprint-lock.js'
import { changeMembers } from '../../../packages/domain/src/sprint-members.js'
import { sprintDetail, sprintList } from '../../../packages/domain/src/sprint-read.js'
import { createSprint, editSprint, startSprint } from '../../../packages/domain/src/sprint-write.js'
import type { Routes } from './http.js'

export function registerSprints(routes: Routes) {
  routes.tenant('sprint.list', ({ tx, actor, params, query, secret }) =>
    sprintList(tx, actor, secret, params.id!, query as SprintQuery),
  )
  routes.tenant('sprint.get', ({ tx, actor, params, query, secret }) =>
    sprintDetail(tx, actor, secret, params.id!, query as SprintQuery),
  )
  routes.tenant(
    'sprint.create',
    ({ tx, actor, body }) => createSprint(tx, actor, body as SprintCreate),
    ({ tx, actor, body }) => manageSprintBoard(tx, actor, (body as SprintCreate).board_id),
  )
  routes.tenant(
    'sprint.edit',
    ({ tx, actor, params, body, version }) => editSprint(tx, actor, params.id!, body as SprintEdit, version),
    ({ tx, actor, params }) => authorizeSprint(tx, actor, params.id!),
  )
  routes.tenant(
    'sprint.members',
    ({ tx, actor, params, body, version }) =>
      changeMembers(tx, actor, params.id!, body as SprintMembers, version),
    ({ tx, actor, params, body }) => {
      const { add_ids, remove_ids, from_sprint_id } = body as SprintMembers
      return authorizeSprint(tx, actor, params.id!, from_sprint_id, [...add_ids, ...remove_ids])
    },
  )
  routes.tenant(
    'sprint.start',
    ({ tx, actor, params, body, version }) =>
      startSprint(tx, actor, params.id!, body as SprintDates, version),
    ({ tx, actor, params }) => authorizeSprint(tx, actor, params.id!),
  )
  routes.tenant('sprint.completion', ({ tx, actor, params, secret }) =>
    completion(tx, actor, secret, params.id!),
  )
  routes.tenant(
    'sprint.complete',
    ({ tx, actor, secret, params, body, version }) =>
      completeSprint(tx, actor, secret, params.id!, body as SprintComplete, version),
    ({ tx, actor, params, body }) => {
      const dest = (body as SprintComplete).destination
      return authorizeSprint(tx, actor, params.id!, dest.kind === 'PLANNED' ? dest.id : undefined)
    },
  )
}
