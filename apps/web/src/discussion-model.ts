import type { IssueComment } from '../../../packages/contracts/src/types.js'

export interface Thread {
  root: IssueComment
  replies: IssueComment[]
}

export function discussionThreads(items: readonly IssueComment[]): Thread[] {
  const roots = new Map<string, Thread>()
  const ordered = [...items].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  for (const entry of ordered) if (!entry.parent_id) roots.set(entry.id, { root: entry, replies: [] })
  for (const entry of ordered) {
    if (!entry.parent_id) continue
    const thread = roots.get(entry.parent_id)
    if (thread) thread.replies.push(entry)
    else roots.set(entry.id, { root: entry, replies: [] })
  }
  return [...roots.values()]
}

export function validComment(text: string) {
  return text.trim().length > 0 && Array.from(text).length <= 30_000
}

export function commentBody(body: string, internal: boolean, parent?: IssueComment) {
  const root = parent?.parent_id ?? parent?.id
  return {
    body: body.trim(),
    visibility: internal || parent?.visibility === 'INTERNAL' ? 'INTERNAL' as const : 'SHARED' as const,
    ...(root ? { parent_id: root } : {}),
  }
}

export function mayEditComment(comment: IssueComment, userId: string, permissions: readonly string[]) {
  if (comment.deleted_at) return false
  const allowed = permissions.includes(comment.visibility === 'INTERNAL' ? 'comment.internal' : 'comment.shared')
  return allowed && (comment.author.id === userId || permissions.includes('comment.moderate'))
}

const prefix = 'kontur.comment:'
type Scope = { tenant: string; user: string; issue: string; reply?: string; editing?: string }
export type CommentDraft = { text: string; internal: boolean }

export function draftKey({ tenant, user, issue, reply, editing }: Scope) {
  const suffix = editing ? 'edit-' + editing : reply ? 'reply-' + reply : 'new'
  return [prefix + tenant, user, issue, suffix].join(':')
}

export function loadDraft(key: string): CommentDraft | undefined {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return undefined
    const draft: unknown = JSON.parse(raw)
    if (draft && typeof draft === 'object' && 'text' in draft && typeof draft.text === 'string' &&
        'internal' in draft && typeof draft.internal === 'boolean') {
      return { text: draft.text, internal: draft.internal }
    }
  } catch { /* private mode may disable tab storage */ }
  return undefined
}

export function storeDraft(key: string, draft: CommentDraft): boolean {
  try {
    if (draft.text) sessionStorage.setItem(key, JSON.stringify(draft))
    else sessionStorage.removeItem(key)
    return true
  } catch { return false }
}

export function clearDrafts(tenant?: string) {
  try {
    const start = tenant ? prefix + tenant + ':' : prefix
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index)
      if (key?.startsWith(start)) sessionStorage.removeItem(key)
    }
  } catch { /* no storage access */ }
}
