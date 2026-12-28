import type { z } from 'zod'
import type { pageQuery } from '../../../packages/contracts/src/base.js'
import type { inboxQuery, newComment } from '../../../packages/contracts/src/discussion.js'
import {
  getDraft,
  requireDraftAuthor,
  commentAction,
  saveDraft,
  getComments,
  getHistory,
  createComment,
  editComment,
  deleteComment,
  requireComment,
} from '../../../packages/domain/src/comments.js'
import {
  listNotifications,
  readNotification,
  requireNotification,
} from '../../../packages/domain/src/notifications.js'
import { requireIssue } from '../../../packages/domain/src/permissions.js'
import type { Routes, TenantContext } from './http.js'
import { registerStream } from './stream.js'

export function registerDiscussion(routes: Routes) {
  const editor = ({ tx, actor, params }: TenantContext) => requireComment(tx, actor, params.id!, true)
  routes.tenant('comment.list', ({ tx, actor, secret, params, query }) =>
    getComments(tx, actor, secret, params.id!, query as z.infer<typeof pageQuery>),
  )
  routes.tenant(
    'comment.create',
    ({ tx, actor, params, body }) => createComment(tx, actor, params.id!, body as z.infer<typeof newComment>),
    ({ tx, actor, params, body }) =>
      requireIssue(tx, actor, params.id!, commentAction((body as z.infer<typeof newComment>).visibility)),
  )
  routes.tenant(
    'comment.edit',
    ({ tx, actor, params, body, version }) =>
      editComment(tx, actor, params.id!, (body as { body: string }).body, version),
    editor,
  )
  routes.tenant(
    'comment.remove',
    ({ tx, actor, params, version }) => deleteComment(tx, actor, params.id!, version),
    editor,
  )
  routes.tenant('draft.get', ({ tx, actor, params }) => getDraft(tx, actor, params.id!))
  routes.tenant(
    'draft.save',
    ({ tx, actor, params, body }) => saveDraft(tx, actor, params.id!, (body as { body: string }).body),
    ({ tx, actor, params }) => requireDraftAuthor(tx, actor, params.id!),
  )
  routes.tenant('issue.history', ({ tx, actor, secret, params, query }) =>
    getHistory(tx, actor, secret, params.id!, query as z.infer<typeof pageQuery>),
  )
  routes.tenant('notification.list', ({ tx, actor, secret, query }) => {
    const { unread_only, ...params } = query as z.infer<typeof inboxQuery>
    return listNotifications(tx, actor, secret, { ...params, unread_only: unread_only === 'true' })
  })
  routes.tenant(
    'notification.read',
    ({ tx, actor, params, body, version }) =>
      readNotification(tx, actor, params.id!, (body as { read: boolean }).read, version),
    ({ tx, actor, params }) => requireNotification(tx, actor, params.id!),
  )
  registerStream(routes)
}
