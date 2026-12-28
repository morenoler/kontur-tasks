import { discoveryOperations } from './discovery.js'
import { portfolioOperations } from './portfolio.js'
import { feedbackOperations } from './feedback-operations.js'
import { ideaOperations } from './idea-operations.js'
import { portfolioWorkOperations } from './portfolio-work.js'
import { aiSettingOperations } from './ai-settings.js'
import { aiSessionOperations } from './ai-sessions.js'
import { portalDialogueOperations } from './portal-dialogues.js'
import { serviceBrandOperations } from './service-brands.js'
import { assetAqlOperations } from './asset-aql.js'
import { assetImportOperations } from './asset-imports.js'
import { assetOperations } from './assets.js'
import { opsIncidentOperations } from './ops-incident-operations.js'
import { opsChangeOperations } from './ops-changes.js'
import { opsServiceOperations } from './ops-services.js'
import { serviceUploadOperations } from './service-uploads.js'
import { serviceOperations } from './service-operations.js'
import { channelOperations as serviceChannelOperations } from './service-channels.js'
import { knowledgeOperations } from './service-knowledge.js'
import { queueOperations } from './service-queues.js'
import { planOperations } from './plans.js'
import { scimOperations } from './scim.js'
import { federationOperations } from './federation.js'
import { dashboardOperations } from './dashboards.js'
import { sheetOperations } from './sheets.js'
import { ruleOperations } from './rules.js'
import { featureOperations } from './features.js'
import { goalOperations } from './goals.js'
import { sandboxOperations } from './sandbox.js'
import { integrationOperations } from './integrations.js'
import { channelOperations } from './channels.js'
import { viewOperations } from './views.js'
import { formOperations } from './forms.js'
import { catalogOperations } from './dictionaries.js'
import { fieldOperations } from './fields.js'
import { policyOperations } from './policy.js'
import { accessOperations } from './access.js'
import { limitOperations } from './limits.js'
import { releaseOperations } from './releases.js'
import { reportOperations } from './reports.js'
import { sprintOperations } from './sprints.js'
import { boardOperations } from './boards.js'
import { searchOperations } from './search.js'
import { componentOperations } from './components.js'
import { worklogOperations } from './worklogs.js'
import { discussionOperations } from './discussion.js'
import { lifecycleOperations } from './lifecycle.js'
import { issueOperations } from './issues.js'
import { projectOperations } from './projects.js'
import { attachmentOperations } from './attachments.js'
import { approvalOperations } from './approvals.js'
import { workflowOperations } from './workflows.js'
import { batchOperations } from './batches.js'
import { jobOperations } from './jobs.js'
import { common, type Operation } from './base.js'
import { identityOperations } from './identity.js'
export * from './base.js'
export const operations: Operation[] = [
  ...discoveryOperations,
  ...ideaOperations,
  ...feedbackOperations,
  ...portfolioOperations,
  ...portfolioWorkOperations,
  ...aiSettingOperations,
  ...aiSessionOperations,
  ...portalDialogueOperations,
  ...serviceBrandOperations,
  ...assetAqlOperations,
  ...assetImportOperations,
  ...assetOperations,
  ...opsIncidentOperations,
  ...opsChangeOperations,
  ...opsServiceOperations,
  ...serviceUploadOperations,
  ...serviceOperations,
  ...queueOperations,
  ...serviceChannelOperations,
  ...knowledgeOperations,
  ...dashboardOperations,
  ...sheetOperations,
  ...ruleOperations,
  ...featureOperations,
  ...goalOperations,
  ...planOperations,
  ...sandboxOperations,
  ...integrationOperations,
  ...channelOperations,
  ...accessOperations,
  ...policyOperations,
  ...limitOperations,
  ...boardOperations,
  ...sprintOperations,
  ...reportOperations,
  ...releaseOperations,
  ...searchOperations,
  ...common,
  ...identityOperations,
  ...federationOperations,
  ...scimOperations,
  ...projectOperations,
  ...workflowOperations,
  ...approvalOperations,
  ...attachmentOperations,
  ...jobOperations,
  ...batchOperations,
  ...issueOperations,
  ...lifecycleOperations,
  ...fieldOperations,
  ...catalogOperations,
  ...discussionOperations,
  ...worklogOperations,
  ...componentOperations,
  ...viewOperations,
  ...formOperations,
]
export const hasCommandKey = (op: Operation) =>
  op.method !== 'GET' &&
  !op.read &&
  op.scope !== 'public' &&
  op.scope !== 'scim' &&
  op.scope !== 'optional_identity' &&
  op.id !== 'auth.logout'
export const successStatus = (op: Operation) => op.status ?? 200
export const toFastifyPath = (op: Operation) => op.path.replace(/\{([a-z_]+)\}/g, ':$1')
export function getOperation(id: string): Operation {
  const op = operations.find((o) => o.id === id)
  if (!op) throw new Error('Undefined API operation: ' + id)
  return op
}
