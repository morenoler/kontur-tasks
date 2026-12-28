import type {
  TeamInput,
  GoalInput,
  GoalLinkInput,
  GoalUpdateInput,
} from '../../../packages/contracts/src/goals.js'
import {
  getTeam,
  listTeams,
  manageTeam,
  saveTeam,
  internalMember,
  type TeamQuery,
} from '../../../packages/domain/src/teams.js'
import {
  getGoal,
  listGoals,
  goalAccess,
  saveGoal,
  setGoalLinks,
  type GoalQuery,
} from '../../../packages/domain/src/goals.js'
import {
  getUpdate,
  listUpdates,
  postUpdate,
  setGoalSubscription,
  listGoalNotices,
  markGoalNotice,
  noticeAccess,
  type FeedQuery,
} from '../../../packages/domain/src/goal-updates.js'
import type { Routes, TenantContext } from './http.js'

const writer = ({ tx, actor, params }: TenantContext) => goalAccess(tx, actor, params.id!, true)
const internal = ({ actor }: TenantContext) => internalMember(actor)
export function registerGoals(routes: Routes) {
  routes.tenant('team.list', ({ tx, actor, secret, query }) =>
    listTeams(tx, actor, secret, query as TeamQuery),
  )
  routes.tenant('team.get', ({ tx, actor, params }) => getTeam(tx, actor, params.id!))
  routes.tenant('team.create', ({ tx, actor, body }) => saveTeam(tx, actor, body as TeamInput), internal)
  routes.tenant(
    'team.update',
    ({ tx, actor, params, body, version }) =>
      saveTeam(tx, actor, body as Partial<TeamInput>, params.id!, version),
    ({ tx, actor, params }) => manageTeam(tx, actor, params.id!),
  )
  routes.tenant('goal.list', ({ tx, actor, secret, query }) =>
    listGoals(tx, actor, secret, query as GoalQuery),
  )
  routes.tenant('goal.get', ({ tx, actor, params }) => getGoal(tx, actor, params.id!))
  routes.tenant('goal.create', ({ tx, actor, body }) => saveGoal(tx, actor, body as GoalInput), internal)
  routes.tenant(
    'goal.update',
    ({ tx, actor, params, body, version }) =>
      saveGoal(tx, actor, body as Partial<GoalInput>, params.id!, version),
    writer,
  )
  routes.tenant(
    'goal.links',
    ({ tx, actor, params, body, version }) =>
      setGoalLinks(tx, actor, params.id!, (body as { links: GoalLinkInput[] }).links, version),
    writer,
  )
  routes.tenant('goal.updates', ({ tx, actor, params, secret, query }) =>
    listUpdates(tx, actor, params.id!, secret, query as TeamQuery),
  )
  routes.tenant('goal.entry', ({ tx, actor, params }) => getUpdate(tx, actor, params.id!, params.update_id!))
  routes.tenant(
    'goal.post',
    ({ tx, actor, params, body, version }) =>
      postUpdate(tx, actor, params.id!, body as GoalUpdateInput, version),
    writer,
  )
  routes.tenant(
    'goal.subscription',
    ({ tx, actor, params, body }) =>
      setGoalSubscription(tx, actor, params.id!, (body as { subscribed: boolean }).subscribed),
    ({ tx, actor, params }) => goalAccess(tx, actor, params.id!),
  )
  routes.tenant('goal.inbox', ({ tx, actor, secret, query }) =>
    listGoalNotices(tx, actor, secret, query as FeedQuery),
  )
  routes.tenant(
    'goal.read',
    ({ tx, actor, params, body, version }) =>
      markGoalNotice(tx, actor, params.id!, (body as { read: boolean }).read, version),
    ({ tx, actor, params }) => noticeAccess(tx, actor, params.id!),
  )
}
