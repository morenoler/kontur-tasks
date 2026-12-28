import { operationalTypes } from './ops-scheme.js'
import type { Tx } from '../../db/src/index.js'
import type {} from '../../db/src/plans-schema.js'
import type {} from '../../db/src/service-schema.js'
import type { IssueDetail } from '../../contracts/src/types.js'
import type { Context } from './context.js'
import { invalid } from './errors.js'
import { requireProject } from './permissions.js'

// Both conversion and project moves pass here on preview and repeat this
// validation before writing. Cross-module bindings are checked before
// narrowing to any particular issue type.
export async function checkIssueRelocation(
  tx: Tx,
  ctx: Context,
  issue: IssueDetail,
  target: { project_id: string; type_id: string; level: number },
) {
  if (issue.project_id !== target.project_id || issue.type.id !== target.type_id) {
    if (operationalTypes.includes(issue.type.code)) invalid('type_id', 'MANAGED_ISSUE')
    const portal = await tx
      .selectFrom('service_requests')
      .select('id')
      .where('issue_id', '=', issue.id)
      .executeTakeFirst()
    if (portal) invalid(target.project_id !== issue.project_id ? 'project_id' : 'type_id', 'SERVICE_REQUEST')
  }
  if (issue.type.level !== 1) return
  const parent = await tx
    .selectFrom('portfolio_parents as p')
    .innerJoin('portfolio_initiatives as a', 'a.id', 'p.parent_id')
    .where('p.issue_id', '=', issue.id)
    .select('a.project_id')
    .executeTakeFirst()
  if (!parent) return
  if (target.level !== 1) invalid('type_id', 'PORTFOLIO_PARENT')
  if (target.project_id === issue.project_id) return
  for (const id of new Set([issue.project_id, target.project_id, parent.project_id]))
    await requireProject(tx, ctx, id, 'plan.manage')
}
