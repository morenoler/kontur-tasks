import type { NewIdea } from '../../../packages/contracts/src/ideas.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import type {
  RegisterSource,
  FeedbackQuery,
  FeedbackImport,
  FeedbackRevision,
  FeedbackAudience,
  SignalInput,
  LinkSignal,
} from '../../../packages/contracts/src/feedback.js'
import { requireDiscovery } from '../../../packages/domain/src/discovery-access.js'
import {
  feedbackSources,
  getSource,
  inbox,
  getFeedback,
  requireFeedback,
} from '../../../packages/domain/src/feedback-read.js'
import {
  registerFeedbackSource,
  importFeedback,
  editFeedback,
} from '../../../packages/domain/src/feedback.js'
import { projectSignals, getSignal, ideaSignals } from '../../../packages/domain/src/feedback-signals.js'
import {
  authorizeSignal,
  authorizeFromSignal,
  createFromSignal,
  createSignal,
  authorizeSignalLink,
  changeSignalLink,
} from '../../../packages/domain/src/feedback-links.js'
import type { Routes, TenantContext } from './http.js'

export function registerFeedback(routes: Routes) {
  routes.tenant('feedback.sources', ({ tx, actor, secret, params, query }) =>
    feedbackSources(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant(
    'feedback.register',
    ({ tx, actor, params, body }) => registerFeedbackSource(tx, actor, params.id!, body as RegisterSource),
    ({ tx, actor, params }) => requireDiscovery(tx, actor, params.id!, 'edit'),
  )
  routes.tenant('feedback.source', ({ tx, actor, params }) => getSource(tx, actor, params.id!))
  routes.tenant('feedback.inbox', ({ tx, actor, secret, params, query }) =>
    inbox(tx, actor, secret, params.id!, query as FeedbackQuery),
  )
  routes.tenant(
    'feedback.import',
    ({ tx, actor, params, body }) => importFeedback(tx, actor, params.id!, body as FeedbackImport),
    ({ tx, actor, params, body }) => getSource(tx, actor, (body as FeedbackImport).source_id, params.id!),
  )
  routes.tenant('feedback.get', ({ tx, actor, params }) => getFeedback(tx, actor, params.id!))
  for (const action of ['feedback.revise', 'feedback.audience'])
    routes.tenant(
      action,
      ({ tx, actor, params, body, version }) =>
        editFeedback(tx, actor, params.id!, body as FeedbackRevision | FeedbackAudience, version),
      ({ tx, actor, params }) => requireFeedback(tx, actor, params.id!, true),
    )
  routes.tenant('feedback.signals', ({ tx, actor, secret, params, query }) =>
    projectSignals(tx, actor, secret, params.id!, query as PageQuery),
  )
  routes.tenant(
    'feedback.createSignal',
    ({ tx, actor, body }) => createSignal(tx, actor, body as SignalInput),
    ({ tx, actor, body }) => authorizeSignal(tx, actor, body as SignalInput),
  )
  routes.tenant('feedback.signal', ({ tx, actor, params }) => getSignal(tx, actor, params.id!))
  routes.tenant(
    'feedback.createIdea',
    ({ tx, actor, params, body }) => createFromSignal(tx, actor, params.id!, body as NewIdea),
    ({ tx, actor, params }) => authorizeFromSignal(tx, actor, params.id!),
  )
  routes.tenant('idea.signals', ({ tx, actor, secret, params, query }) =>
    ideaSignals(tx, actor, secret, params.id!, query as PageQuery),
  )
  for (const attach of [true, false]) {
    const signal = ({ params, body }: TenantContext) =>
      attach ? (body as LinkSignal).signal_id : params.signal_id!
    routes.tenant(
      attach ? 'idea.attachSignal' : 'idea.detachSignal',
      (ctx) => changeSignalLink(ctx.tx, ctx.actor, ctx.params.id!, signal(ctx), attach, ctx.version),
      (ctx) => authorizeSignalLink(ctx.tx, ctx.actor, ctx.params.id!, signal(ctx)),
    )
  }
}
