import { randomUUID } from 'node:crypto'
import type { IssueDetail } from '../../packages/contracts/src/types.js'
import type { ViewItems } from '../../packages/contracts/src/views.js'
import type { BoardView } from '../../packages/contracts/src/boards.js'
import type { Session, Project, RequestKind } from './profile.js'

export type Target = { origin: string; url: string }
type Identity = Pick<Session, 'tenant' | 'token' | 'csrf'>
export function endpoint(target: Target, user: Identity, path: string) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(target.url) || !path.startsWith('/'))
    throw Error('Local server required')
  return target.url + '/api/v1/tenants/' + user.tenant + path
}
export class RequestFailure extends Error {
  constructor(readonly reason: string) {
    super('Request failed · ' + reason)
  }
}
export function check(valid: unknown): asserts valid {
  if (!valid) throw new RequestFailure('response')
}
type Options = {
  method?: 'PATCH' | 'PUT' | 'POST'
  body?: unknown
  version?: number
  key?: string
  expected?: number
  timeout?: number
}
export async function request<T>(
  target: Target,
  user: Identity,
  path: string,
  opts: Options = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Cookie: 'kontur_session=' + user.token,
    'X-CSRF-Token': user.csrf,
    Origin: target.origin,
  }
  if (opts.method) headers['Idempotency-Key'] = opts.key ?? randomUUID()
  if (opts.version !== undefined) headers['If-Match'] = '"' + opts.version + '"'
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  const signal = AbortSignal.timeout(opts.timeout ?? 15000)
  try {
    const res = await fetch(endpoint(target, user, path), {
      method: opts.method ?? 'GET',
      headers,
      body: JSON.stringify(opts.body),
      signal,
      redirect: 'error',
    })
    const text = await res.text()
    if (res.status !== (opts.expected ?? 200)) throw new RequestFailure(String(res.status))
    try {
      return JSON.parse(text) as T
    } catch {
      throw new RequestFailure('json')
    }
  } catch (e) {
    if (e instanceof RequestFailure) throw e
    throw new RequestFailure(signal.aborted ? 'timeout' : 'transport')
  }
}

type Entry = { key: string; id: string; version: number; summary?: string }
function validatePage(rows: Entry[], project: Project) {
  check(rows.length > 0 && rows.length <= 50 && new Set(rows.map((r) => r.id)).size === rows.length)
  for (const row of rows) {
    const n = Number(row.key.split('-')[1])
    check(
      row.key === project.key + '-' + n &&
        n <= project.total &&
        n > 0 &&
        n % 10 !== 0 &&
        row.version >= 10 &&
        row.summary,
    )
  }
}
export async function exercise(target: Target, user: Session, kind: RequestKind, random: () => number) {
  const project = user.projects[Math.floor(random() * user.projects.length)]!
  const send = <T>(path: string, opts?: Options) => request<T>(target, user, path, opts)
  switch (kind) {
    case 'card': {
      const n = Math.floor(random() * project.total) + 1
      const key = project.key + '-' + (n % 10 === 0 ? n - 1 : n)
      const card = await send<IssueDetail>('/issues/by-key/' + key)
      check(card.key === key && card.project_id === project.id && card.version >= 10 && card.summary)
      break
    }
    case 'list': {
      const page = await send<ViewItems>('/projects/' + project.id + '/view-items?kind=LIST&limit=50')
      validatePage(page.data, project)
      check(page.data.length === 50 && page.total === project.total * 0.9)
      break
    }
    case 'board': {
      const board = await send<BoardView>('/boards/' + project.board + '?limit=50')
      check(board.id === project.board && board.columns.length > 0)
      for (const column of board.columns) if (column.count) validatePage(column.data, project)
      check(board.columns.reduce((s, c) => s + c.count, 0) === project.total * 0.9)
      break
    }
    case 'search': {
      const jql =
        'project = ' +
        project.key +
        ' AND statusCategory != Done AND priority = NORMAL ORDER BY due ASC, updated DESC'
      const page = await send<{ data: (Entry & { due: string })[] }>('/search', {
        method: 'POST',
        body: {
          jql,
          limit: 50,
          fields: ['key', 'summary', 'status', 'assignee', 'priority', 'updated', 'due'],
        },
      })
      validatePage(page.data, project)
      check(
        page.data.length === 50 &&
          page.data.every((r, i) => !!r.due && (!i || r.due >= page.data[i - 1]!.due)),
      )
      break
    }
    case 'edit': {
      const { id, version } = user.edit
      const flagged = version % 2 === 0
      const changed = await send<IssueDetail>('/issues/' + id, {
        method: 'PATCH',
        version,
        body: { flagged },
      })
      check(changed.id === id && changed.version === version + 1 && changed.flagged === flagged)
      user.edit.version = changed.version
      break
    }
    case 'report': {
      const to = new Date().toISOString().slice(0, 10),
        from = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)
      const report = await send<{
        source_id: string
        basis: string
        totals: { count: number; remaining: number }
      }>('/reports/query', {
        method: 'POST',
        body: {
          source_id: user.sprint,
          source_type: 'SPRINT',
          report: 'BURNDOWN',
          from,
          to,
          timezone: 'UTC',
        },
      })
      check(
        report.source_id === user.sprint &&
          report.basis === 'SPRINT_EVENTS' &&
          report.totals?.count === user.sprintSize &&
          report.totals.remaining > 0,
      )
      break
    }
  }
}
