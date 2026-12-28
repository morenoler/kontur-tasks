import { createHash } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import { z } from 'zod'
import { devInput, type DevInput } from '../../contracts/src/development.js'
import { invalid, Problem } from '../../domain/src/errors.js'

type Repository = { provider: 'GITHUB' | 'GITLAB'; external_account: string; project_scope: string[] }
const text = z.string().trim().min(1)
const numberLike = z.union([text, z.int().positive()]).transform(String)
const commit = z.object({ id: text, message: z.string(), timestamp: text, url: text })
const push = z.object({
  ref: text,
  deleted: z.boolean().optional(),
  after: text.optional(),
  commits: z.array(commit).max(2048),
  head_commit: commit.nullish(),
  event_created_at: text.optional(),
})
const github = z.object({
  repository: z.object({
    full_name: text,
    html_url: text,
    pushed_at: z.union([text, z.number()]).optional(),
  }),
})
const gitlab = z.object({
  project: z.object({ path_with_namespace: text, web_url: text }),
  object_kind: text,
})
const request = z.object({
  number: numberLike,
  html_url: text,
  title: text,
  state: text,
  merged: z.boolean().optional(),
  updated_at: text,
  head: z.object({ ref: text, sha: text.optional() }),
})
const merge = z.object({
  iid: numberLike,
  url: text,
  title: text,
  state: text,
  updated_at: text,
  source_branch: text,
  last_commit: z.object({ id: text }).optional(),
})
const workflow = z.object({
  id: numberLike,
  html_url: text,
  head_sha: text,
  name: text.nullish(),
  updated_at: text,
  created_at: text,
  status: text,
  conclusion: text.nullish(),
})
const pipeline = z.object({
  id: numberLike,
  sha: text,
  status: text,
  url: text.optional(),
  name: text.nullish(),
  created_at: text,
  updated_at: text.nullish(),
  finished_at: text.nullish(),
})
const envelope = z.object({
  delivery_id: text,
  project_id: z.uuid().optional(),
  events: z.array(devInput).min(1).max(2049),
})
function parsed<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) invalid('event')
  return result.data
}
function instant(value: string | number) {
  const n = typeof value === 'number' ? value * 1000 : Date.parse(value)
  if (!Number.isFinite(n) || n <= 0) invalid('occurred_at')
  return new Date(n).toISOString()
}
function delivery(headers: IncomingHttpHeaders, key: string) {
  const header = headers[key]
  if (typeof header !== 'string' || header.trim() === '' || header.length > 255) invalid('delivery_id')
  return header
}
function hash(value: string) {
  return createHash('sha256').update(value).digest('hex')
}
function branchEvents(provider: Repository['provider'], base: string, value: unknown, at?: string | number) {
  const event = parsed(push, value)
  if (!event.ref.startsWith('refs/heads/')) invalid('ref')
  const branch = event.ref.slice('refs/heads/'.length)
  const removed = event.deleted || !!event.after?.match(/^0+$/)
  const entries = new Map(event.commits.map((row) => [row.id, row]))
  if (event.head_commit) entries.set(event.head_commit.id, event.head_commit)
  const time = instant(
    event.event_created_at ??
      at ??
      event.head_commit?.timestamp ??
      event.commits.at(-1)?.timestamp ??
      new Date().toISOString(),
  )
  const root = base.replace(/\/$/, '') + (provider === 'GITHUB' ? '/tree/' : '/-/tree/')
  const events = [
    {
      kind: 'BRANCH',
      external_id: branch,
      occurred_at: time,
      payload: {
        url: root + branch.split('/').map(encodeURIComponent).join('/'),
        state: removed ? 'DELETED' : 'ACTIVE',
        branch,
      },
    },
  ]
  return [
    ...events,
    ...Array.from(entries.values(), (row) => ({
      kind: 'COMMIT',
      external_id: row.id,
      occurred_at: instant(row.timestamp),
      payload: { url: row.url, state: 'PUSHED', message: row.message },
    })),
  ]
}

function githubObjects(value: unknown, kind: string, repo: z.infer<typeof github>['repository']) {
  if (kind === 'push') return branchEvents('GITHUB', repo.html_url, value, repo.pushed_at)
  if (kind === 'pull_request' || kind === 'pull_request_review') {
    const { pull_request: pr, review } = parsed(
      z.object({
        pull_request: request,
        review: z.object({ state: text, submitted_at: text.optional() }).optional(),
      }),
      value,
    )
    return [
      {
        kind: 'PULL_REQUEST',
        external_id: pr.number,
        occurred_at: instant(review?.submitted_at ?? pr.updated_at),
        payload: {
          url: pr.html_url,
          title: pr.title,
          branch: pr.head.ref,
          state: pr.merged ? 'MERGED' : pr.state,
          approved: review ? review.state.toLowerCase() === 'approved' : undefined,
          commit_ids: pr.head.sha ? [pr.head.sha] : [],
        },
      },
    ]
  }
  if (kind === 'workflow_run') {
    const { workflow_run: run } = parsed(z.object({ workflow_run: workflow }), value)
    return [
      {
        kind: 'BUILD',
        external_id: run.id,
        occurred_at: instant(run.updated_at),
        payload: {
          url: run.html_url,
          state: run.conclusion === 'failure' ? 'FAILED' : (run.conclusion ?? run.status),
          completed_at: run.conclusion ? instant(run.updated_at) : undefined,
          commit_ids: [run.head_sha],
          pipeline: run.name ?? 'actions',
        },
      },
    ]
  }
  invalid('event')
}
function gitlabObjects(value: unknown, kind: string, base: string) {
  if (kind === 'push') return branchEvents('GITLAB', base, value)
  if (kind === 'merge_request') {
    const { object_attributes: pr } = parsed(z.object({ object_attributes: merge }), value)
    return [
      {
        kind: 'PULL_REQUEST',
        external_id: pr.iid,
        occurred_at: instant(pr.updated_at),
        payload: {
          url: pr.url,
          title: pr.title,
          branch: pr.source_branch,
          state: pr.state === 'opened' ? 'OPEN' : pr.state,
          commit_ids: pr.last_commit ? [pr.last_commit.id] : [],
        },
      },
    ]
  }
  if (kind === 'pipeline') {
    const { object_attributes: run } = parsed(z.object({ object_attributes: pipeline }), value)
    return [
      {
        kind: 'BUILD',
        external_id: run.id,
        occurred_at: instant(run.updated_at ?? run.finished_at ?? run.created_at),
        payload: {
          url: run.url ?? base + '/-/pipelines/' + run.id,
          state: run.status,
          completed_at: run.finished_at ? instant(run.finished_at) : undefined,
          commit_ids: [run.sha],
          pipeline: run.name ?? 'gitlab',
        },
      },
    ]
  }
  invalid('event')
}

/** Project and repository come from the server-side binding. A repository
 * with multiple projects must explicitly include a permitted project_id. */
export function repositoryEvents(service: Repository, headers: IncomingHttpHeaders, value: unknown) {
  const single = devInput.safeParse(value)
  if (single.success) return { delivery_id: single.data.delivery_id, events: [single.data] }
  const binding = parsed(z.object({ project_id: z.uuid().optional() }), value)
  const project_id =
    binding.project_id ?? (service.project_scope.length === 1 ? service.project_scope[0] : undefined)
  if (!project_id) invalid('project_id')
  let delivery_id: string, objects
  if (service.provider === 'GITHUB') {
    const { repository } = parsed(github, value)
    if (repository.full_name !== service.external_account) throw new Problem('FORBIDDEN')
    delivery_id = delivery(headers, 'x-github-delivery')
    const kind = delivery(headers, 'x-github-event')
    if (kind === 'ping') return { delivery_id, events: [] }
    objects = githubObjects(value, kind, repository)
  } else {
    const { project, object_kind } = parsed(gitlab, value)
    if (project.path_with_namespace !== service.external_account) throw new Problem('FORBIDDEN')
    delivery_id = delivery(headers, headers['webhook-id'] ? 'webhook-id' : 'x-gitlab-event-uuid')
    objects = gitlabObjects(value, object_kind, project.web_url)
  }
  const events = objects.map((obj, index) => ({
    ...obj,
    delivery_id: hash(delivery_id + ':' + index),
    revision: Date.parse(obj.occurred_at),
    payload: { ...obj.payload, project_id },
  }))
  return parsed(envelope, { delivery_id, events })
}
export type RepositoryEvents = { delivery_id: string; events: DevInput[] }
