import { lifecycleActions, type LifecycleQuery } from '../../../packages/contracts/src/lifecycle.js'
import { listLifecycle, changeLifecycle } from '../../../packages/domain/src/lifecycle.js'
import { conversionOptions, previewConversion, convert } from '../../../packages/domain/src/convert.js'
import { cloneIssue } from '../../../packages/domain/src/issue-clone.js'
import { splitIssue } from '../../../packages/domain/src/issue-split.js'
import type { ConvertInput, CloneInput, SplitInput } from '../../../packages/contracts/src/issues.js'
import type { z } from 'zod'
import type { changeStatus } from '../../../packages/contracts/src/issues.js'
import {
  createIssue,
  editIssue,
  type CreateIssue,
  type EditIssue,
} from '../../../packages/domain/src/issues.js'
import { getIssue, getHome } from '../../../packages/domain/src/issue-read.js'
import { addIssueLink, removeIssueLink, type LinkInput } from '../../../packages/domain/src/links.js'
import { listTransitions, transitionIssue } from '../../../packages/domain/src/transitions.js'
import { requireIssue, requireProject } from '../../../packages/domain/src/permissions.js'
import { setParticipation } from '../../../packages/domain/src/participation.js'
import { rememberProject } from '../../../packages/domain/src/favorites.js'
import type { Routes } from './http.js'

export function registerIssues(routes: Routes) {
  routes.tenant('issue.lifecycle', ({ tx, actor, params, query, secret }) =>
    listLifecycle(tx, actor, secret, params.id!, query as LifecycleQuery),
  )
  for (const action of lifecycleActions)
    routes.tenant('issue.' + action, ({ tx, actor, params, version }) =>
      changeLifecycle(tx, actor, params.id!, action, version),
    )
  for (const action of ['issue.watch', 'issue.vote'] as const)
    routes.tenant(
      action,
      ({ tx, actor, params, body }) =>
        setParticipation(tx, actor, params.id!, action, (body as { enabled: boolean }).enabled),
      ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, action),
    )
  routes.tenant(
    'issue.clone',
    ({ tx, actor, params, body, version }) => cloneIssue(tx, actor, params.id!, body as CloneInput, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.create'),
  )
  routes.tenant(
    'issue.split',
    ({ tx, actor, params, body, version }) => splitIssue(tx, actor, params.id!, body as SplitInput, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.edit'),
  )
  routes.tenant('home.get', ({ tx, actor }) => getHome(tx, actor))
  routes.tenant(
    'issue.create',
    ({ tx, actor, params, body }) => createIssue(tx, actor, params.id!, body as CreateIssue),
    ({ tx, actor, params }) => requireProject(tx, actor, params.id!, 'issue.create'),
  )
  for (const id of ['issue.get', 'issue.byKey'])
    routes.tenant(id, async ({ tx, actor, params }) => {
      const result = await getIssue(tx, actor, params.key ? { key: params.key } : { id: params.id! })
      if (!result.archived_at) await rememberProject(tx, actor, result.project_id, result.id)
      return result
    })
  routes.tenant(
    'issue.edit',
    ({ tx, actor, params, body, version }) => editIssue(tx, actor, params.id!, body as EditIssue, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.edit'),
  )
  routes.tenant(
    'issue.convert',
    ({ tx, actor, secret, params, body, version }) =>
      convert(tx, actor, secret, params.id!, body as ConvertInput, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.edit'),
  )
  routes.tenant('issue.convertOptions', ({ tx, actor, params, query }) =>
    conversionOptions(tx, actor, params.id!, (query as { type_id: string }).type_id),
  )
  routes.tenant('issue.convertPreview', ({ tx, actor, secret, params, body }) =>
    previewConversion(tx, actor, secret, params.id!, body as ConvertInput),
  )
  routes.tenant(
    'issue.link',
    ({ tx, actor, params, body, version }) => addIssueLink(tx, actor, params.id!, body as LinkInput, version),
    async ({ tx, actor, params, body }) => {
      await requireIssue(tx, actor, params.id!, 'issue.link')
      await requireIssue(tx, actor, (body as LinkInput).target_id, 'issue.link')
    },
  )
  routes.tenant(
    'issue.unlink',
    ({ tx, actor, params, version }) => removeIssueLink(tx, actor, params.id!, params.link_id!, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.link'),
  )
  routes.tenant('issue.transitions', ({ tx, actor, params }) => listTransitions(tx, actor, params.id!))
  routes.tenant(
    'issue.transition',
    ({ tx, actor, params, body, version }) =>
      transitionIssue(tx, actor, params.id!, body as z.infer<typeof changeStatus>, version),
    ({ tx, actor, params }) => requireIssue(tx, actor, params.id!, 'issue.transition'),
  )
}
