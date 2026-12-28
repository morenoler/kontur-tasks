import type { PageQuery } from '../../../packages/contracts/src/access.js'
import type {
  IdeaDeliveryInput,
  IdeaDeliveryResult,
  IdeaNote,
  IdeaPatch,
  IdeaProgressQuery,
  IdeaQuery,
  NewIdea,
  TimelineQuery,
} from '../../../packages/contracts/src/ideas.js'
import { requireDiscovery } from '../../../packages/domain/src/discovery-access.js'
import { createIdea, editIdea } from '../../../packages/domain/src/ideas.js'
import { getIdea, listIdeas, requireIdea } from '../../../packages/domain/src/idea-read.js'
import {
  ideaEvents,
  ideaLinks,
  linkSolution,
  noteIdea,
  voteIdea,
} from '../../../packages/domain/src/idea-collaboration.js'
import {
  authorizeDelivery,
  authorizeWork,
  deliverIdea,
  ideaDeliveries,
  ideaProgress,
  undeliverIdea,
} from '../../../packages/domain/src/idea-deliveries.js'
import type { Authorize, Routes } from './http.js'

export function registerIdeas(routes: Routes) {
  const edit: Authorize = ({ tx, actor, params }) => requireIdea(tx, actor, params.id!, 'edit')
  const contribute: Authorize = ({ tx, actor, params }) => requireIdea(tx, actor, params.id!, 'contribute')
  routes.tenant('idea.list', ({ tx, actor, params, secret, query }) =>
    listIdeas(tx, actor, secret, query as IdeaQuery, params.id!),
  )
  routes.tenant('idea.timeline', ({ tx, actor, secret, query }) =>
    listIdeas(tx, actor, secret, query as TimelineQuery),
  )
  routes.tenant(
    'idea.create',
    ({ tx, actor, params, body }) => createIdea(tx, actor, params.id!, body as NewIdea),
    ({ tx, actor, params }) => requireDiscovery(tx, actor, params.id!, 'create'),
  )
  routes.tenant('idea.get', ({ tx, actor, params }) => getIdea(tx, actor, params.id!))
  routes.tenant(
    'idea.update',
    ({ tx, actor, params, body, version }) => editIdea(tx, actor, params.id!, body as IdeaPatch, version),
    edit,
  )
  routes.tenant(
    'idea.vote',
    ({ tx, actor, params, body, version }) =>
      voteIdea(tx, actor, params.id!, (body as { voted: boolean }).voted, version),
    contribute,
  )
  routes.tenant(
    'idea.note',
    ({ tx, actor, params, body, version }) => noteIdea(tx, actor, params.id!, body as IdeaNote, version),
    contribute,
  )
  routes.tenant('idea.events', ({ tx, actor, secret, params, query }) =>
    ideaEvents(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant('idea.links', ({ tx, actor, secret, params, query }) =>
    ideaLinks(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant(
    'idea.link',
    ({ tx, actor, params, body, version }) =>
      linkSolution(tx, actor, params.id!, (body as { solution_id: string }).solution_id, false, version),
    edit,
  )
  routes.tenant(
    'idea.unlink',
    ({ tx, actor, params, version }) =>
      linkSolution(tx, actor, params.id!, params.solution_id!, true, version),
    edit,
  )
  routes.tenant('idea.deliveries', ({ tx, actor, secret, params, query }) =>
    ideaDeliveries(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant(
    'idea.deliver',
    ({ tx, actor, params, body, version }) =>
      deliverIdea(tx, actor, params.id!, body as IdeaDeliveryInput, version),
    ({ tx, actor, params, body }) => authorizeDelivery(tx, actor, params.id!, body as IdeaDeliveryInput),
    ({ tx, actor }, value) => authorizeWork(tx, actor, (value as IdeaDeliveryResult).issue.id),
  )
  routes.tenant(
    'idea.undeliver',
    ({ tx, actor, params, version }) => undeliverIdea(tx, actor, params.id!, params.delivery_id!, version),
    edit,
  )
  routes.tenant('idea.progress', ({ tx, actor, params, query }) =>
    ideaProgress(tx, actor, params.id!, query as IdeaProgressQuery),
  )
}
