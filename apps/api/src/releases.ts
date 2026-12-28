import type {
  ReleaseCreate,
  ReleaseEdit,
  ReleaseItems,
  ReleaseLinks,
  ReleaseList,
  ReleaseMerge,
  ReleasePublish,
} from '../../../packages/contracts/src/releases.js'
import { requireIssue, requireProject } from '../../../packages/domain/src/permissions.js'
import { mergeReleases, previewMerge, replaceReleases } from '../../../packages/domain/src/release-links.js'
import { publishRelease, releaseReadiness } from '../../../packages/domain/src/release-publish.js'
import { readRelease, getRelease, listReleases } from '../../../packages/domain/src/release-read.js'
import { createRelease, editRelease, releaseAction } from '../../../packages/domain/src/release-write.js'
import type { Routes, TenantContext } from './http.js'
const authorize = ({ tx, actor, params }: TenantContext) => readRelease(tx, actor, params.id!, true)
export function registerReleases(routes: Routes) {
  routes.tenant(
    'release.create',
    ({ tx, actor, params, body }) => createRelease(tx, actor, params.id!, body as ReleaseCreate),
    ({ tx, actor, params }) => requireProject(tx, actor, params.id!, 'release.manage'),
  )
  routes.tenant('release.list', ({ tx, actor, params, query, secret }) =>
    listReleases(tx, actor, secret, params.id!, query as ReleaseList),
  )
  routes.tenant('release.get', ({ tx, actor, params, query, secret }) =>
    getRelease(tx, actor, secret, params.id!, query as ReleaseItems),
  )
  routes.tenant(
    'release.edit',
    ({ tx, actor, params, body, version }) =>
      editRelease(tx, actor, params.id!, version, body as ReleaseEdit),
    authorize,
  )
  for (const action of ['archive', 'restore', 'delete'] as const)
    routes.tenant(
      'release.' + action,
      ({ tx, actor, params, version }) => releaseAction(tx, actor, params.id!, version, action),
      authorize,
    )
  routes.tenant(
    'issue.releases',
    ({ tx, actor, params, version, body }) =>
      replaceReleases(tx, actor, params.id!, version, body as ReleaseLinks),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.edit'),
  )
  routes.tenant(
    'release.mergePreview',
    ({ tx, actor, params, body }) =>
      previewMerge(tx, actor, params.id!, (body as Pick<ReleaseMerge, 'target_id'>).target_id),
    authorize,
  )
  routes.tenant(
    'release.merge',
    ({ tx, actor, params, version, body }) =>
      mergeReleases(tx, actor, params.id!, version, body as ReleaseMerge),
    authorize,
  )
  routes.tenant('release.readiness', ({ tx, actor, params, secret }) =>
    releaseReadiness(tx, actor, secret, params.id!),
  )
  routes.tenant(
    'release.publish',
    ({ tx, actor, params, version, body, secret }) =>
      publishRelease(tx, actor, secret, params.id!, version, body as ReleasePublish),
    authorize,
  )
}
