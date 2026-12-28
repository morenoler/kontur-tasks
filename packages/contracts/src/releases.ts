import { z } from 'zod'
import {
  id,
  version,
  dateTime,
  pageQuery,
  pageOf,
  tenant,
  exampleId as uid,
  errorCase,
  type Operation,
} from './base.js'

const state = z.enum(['PLANNED', 'RELEASED'])
const kind = z.enum(['FIX', 'AFFECTS'])
const fields = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000),
  start_date: z.iso.date().nullable(),
  target_date: z.iso.date().nullable(),
})
const create = fields.partial().required({ name: true })
const edit = fields.partial().refine((v) => Object.keys(v).length > 0)
const release = fields.extend({
  id,
  version,
  project_id: id,
  state,
  released_at: dateTime.nullable(),
  archived_at: dateTime.nullable(),
  merged_into_id: id.nullable(),
})
export const releaseRef = release.pick({ id: true, name: true, state: true, archived_at: true })
export const issueReleases = z.strictObject({ fix: z.array(releaseRef), affects: z.array(releaseRef) })
const ids = z
  .array(id)
  .max(500)
  .refine((arr) => new Set(arr).size === arr.length)
export const releaseLinks = z.strictObject({ fix_ids: ids, affects_ids: ids })
const list = pageQuery.extend({ state: state.optional(), archived: z.enum(['true', 'false']).optional() })
const items = pageQuery.extend({ kind: kind.optional() })
const category = z.enum(['TODO', 'IN_PROGRESS', 'DONE'])
const issue = z.strictObject({
  id,
  key: z.string(),
  summary: z.string(),
  version,
  status_id: id,
  category,
  resolution_id: id.nullable(),
})
const warning = z.strictObject({
  id: z.string(),
  kind: z.enum(['OPEN', 'SUBTASK', 'OPEN_PR', 'FAILED_BUILD', 'REVIEW_REQUIRED']),
  object_id: id.optional(),
  issue_id: id,
  parent_id: id.nullable(),
})
const counts = z.strictObject({
  TODO: z.int().nonnegative(),
  IN_PROGRESS: z.int().nonnegative(),
  DONE: z.int().nonnegative(),
})
const readiness = z.strictObject({
  release,
  progress: z.number().min(0).max(1).nullable(),
  counts,
  open: z.array(issue),
  subtasks: z.array(issue),
  warnings: z.array(warning),
  preview_token: z.string().nullable(),
  development: z
    .strictObject({ incomplete: z.boolean(), last_sync_at: dateTime.nullable(), issues: z.array(issue) })
    .optional(),
})
const decision = z.strictObject({
  open_policy: z.enum(['KEEP', 'MOVE']),
  reason: z.string().trim().min(1).max(1000).optional(),
  target_id: id.optional(),
  target_version: version.optional(),
})
const publish = decision.extend({
  preview_token: z.string().max(1024).min(1),
  acknowledged_ids: z.array(z.string().min(1).max(80)),
})
const merge = z.strictObject({ target_id: id, target_version: version })
const mergeRef = release.pick({ id: true, name: true, version: true })
const impact = z.strictObject({ added: z.int().nonnegative(), duplicates: z.int().nonnegative() })
const mergeReview = z.strictObject({
  source: mergeRef,
  target: mergeRef,
  issue_count: z.int().nonnegative(),
  fix: impact,
  affects: impact,
})
const snapshot = z.strictObject({
  release,
  actor_id: id,
  created_at: dateTime,
  items: z.array(issue),
  warnings: z.array(warning),
  decision,
})
const detail = pageOf(issue).extend({ release, kind, snapshot: snapshot.nullable() })
export type Release = z.infer<typeof release>
export type ReleaseRef = z.infer<typeof releaseRef>
export type IssueReleases = z.infer<typeof issueReleases>
export type ReleaseCreate = z.infer<typeof create>
export type ReleaseEdit = z.infer<typeof edit>
export type ReleaseLinks = z.infer<typeof releaseLinks>
export type ReleaseList = z.infer<typeof list>
export type ReleaseItems = z.infer<typeof items>
export type ReleaseIssue = z.infer<typeof issue>
export type ReleaseWarning = z.infer<typeof warning>
export type ReleaseReadiness = z.infer<typeof readiness>
export type ReleaseDecision = z.infer<typeof decision>
export type ReleasePublish = z.infer<typeof publish>
export type ReleaseMerge = z.infer<typeof merge>
export type ReleaseMergeReview = z.infer<typeof mergeReview>
export type ReleaseSnapshot = z.infer<typeof snapshot>
export type ReleaseDetail = z.infer<typeof detail>
const sample = {
  id: uid,
  version: 1,
  project_id: uid,
  name: '2.1',
  description: '',
  start_date: null,
  target_date: null,
  state: 'PLANNED',
  released_at: null,
  archived_at: null,
  merged_into_id: null,
}
const at = '2027-02-09T10:00:00Z'
const page = { has_more: false, next_cursor: null }
const item = {
  id: uid,
  version: 2,
  key: 'PAY-3',
  summary: 'Обновить справочник',
  status_id: uid,
  category: 'DONE',
  resolution_id: uid,
}
const missing = errorCase(404, 'NOT_FOUND'),
  conflict = errorCase(409, 'CONFLICT'),
  stale = errorCase(412, 'STALE_VERSION')
const base = tenant + '/releases/{id}',
  collection = tenant + '/projects/{id}/releases'
const scope = 'project'
const mergeTarget = '00000000-0000-4000-8000-000000000002'
export const releaseOperations: Operation[] = [
  {
    id: 'release.create',
    scope,
    method: 'POST',
    path: collection,
    summary: 'Запланировать выпуск',
    request: create,
    response: release,
    status: 201,
    examples: [{ body: { name: '2.1' }, result: sample }, conflict],
  },
  {
    id: 'release.list',
    scope,
    method: 'GET',
    path: collection,
    summary: 'Версии проекта',
    query: list,
    response: pageOf(release),
    examples: [{ result: { ...page, data: [sample] } }, missing],
  },
  {
    id: 'release.get',
    scope,
    method: 'GET',
    path: base,
    summary: 'Состав, известные проблемы и снимок выпуска',
    query: items,
    response: detail,
    examples: [{ result: { ...page, data: [item], release: sample, kind: 'FIX', snapshot: null } }, missing],
  },
  {
    id: 'release.edit',
    scope,
    method: 'PATCH',
    path: base,
    match: true,
    summary: 'Изменить версию',
    request: edit,
    response: release,
    examples: [{ body: { name: '2.2' }, result: { ...sample, version: 2, name: '2.2' } }, stale],
  },
  {
    id: 'release.delete',
    scope,
    method: 'DELETE',
    path: base,
    match: true,
    summary: 'Удалить пустую версию',
    status: 204,
    examples: [{ status: 204 }, conflict],
  },
  {
    id: 'release.readiness',
    scope,
    method: 'GET',
    path: base + '/readiness',
    summary: 'Проверить готовность выпуска',
    response: readiness,
    examples: [
      {
        result: {
          release: sample,
          progress: 1,
          counts: { TODO: 0, IN_PROGRESS: 0, DONE: 1 },
          open: [],
          subtasks: [],
          warnings: [],
          preview_token: 'preview',
        },
      },
      missing,
    ],
  },
  {
    id: 'release.publish',
    scope,
    method: 'POST',
    path: base + '/publish',
    match: true,
    summary: 'Подтвердить выпуск и сохранить снимок',
    request: publish,
    response: snapshot,
    examples: [
      {
        body: { preview_token: 'preview', acknowledged_ids: [], open_policy: 'KEEP' },
        result: {
          release: { ...sample, version: 2, state: 'RELEASED', released_at: at },
          actor_id: uid,
          created_at: at,
          items: [item],
          warnings: [],
          decision: { open_policy: 'KEEP' },
        },
      },
      conflict,
    ],
  },
  {
    id: 'release.mergePreview',
    scope,
    method: 'POST',
    read: true,
    path: base + '/merge/preview',
    summary: 'Проверить состав объединения версий и совпадения связей без записи',
    request: merge.pick({ target_id: true }),
    response: mergeReview,
    examples: [
      {
        body: { target_id: mergeTarget },
        result: {
          source: { id: uid, name: '2.1', version: 3 },
          target: { id: mergeTarget, name: '2.2', version: 2 },
          issue_count: 2,
          fix: { added: 1, duplicates: 0 },
          affects: { added: 1, duplicates: 1 },
        },
      },
      errorCase(403, 'FORBIDDEN'),
    ],
  },
  {
    id: 'release.merge',
    scope,
    method: 'POST',
    path: base + '/merge',
    match: true,
    summary: 'Объединить запланированные версии',
    request: merge,
    response: release,
    examples: [{ body: { target_id: uid, target_version: 1 }, result: { ...sample, version: 2 } }, conflict],
  },
  ...(['archive', 'restore'] as const).map((action): Operation => ({
    id: 'release.' + action,
    scope,
    method: 'POST',
    path: base + '/' + action,
    match: true,
    summary: action === 'archive' ? 'Архивировать выпуск' : 'Вернуть выпуск из архива',
    request: z.strictObject({}),
    response: release,
    examples: [
      { body: {}, result: { ...sample, version: 2, archived_at: action === 'archive' ? at : null } },
      stale,
    ],
  })),
]
