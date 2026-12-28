import { registerDiscovery } from './discovery.js'
import { registerPortfolio } from './portfolio.js'
import { registerFeedback } from './feedback.js'
import { registerIdeas } from './ideas.js'
import { registerPortfolioWork } from './portfolio-work.js'
import { registerAiSettings } from './ai-settings.js'
import { registerAiSessions } from './ai-sessions.js'
import { registerPortalDialogues } from './portal-dialogues.js'
import { registerServiceBrands } from './service-brands.js'
import { registerAssetAql } from './asset-aql.js'
import { registerAssetImports } from './asset-imports.js'
import { registerAssets } from './assets.js'
import { registerOpsIncidents } from './ops-incidents.js'
import { registerOpsChanges } from './ops-changes.js'
import { registerOpsServices } from './ops-services.js'
import { registerServiceUploads } from './service-uploads.js'
import { registerService } from './service.js'
import { registerChannels as registerServiceChannels } from './service-channels.js'
import { registerKnowledge } from './service-knowledge.js'
import { registerQueues } from './service-queues.js'
import { registerPlans } from './plans.js'
import { registerScim } from './scim.js'
import { registerFederation } from './federation.js'
import { registerDashboards } from './dashboards.js'
import { registerSheets } from './sheets.js'
import { registerRules } from './rules.js'
import { registerFeatures } from './features.js'
import { registerGoals } from './goals.js'
import { registerSandbox } from './sandbox.js'
import { registerIntegrations } from './integrations.js'
import { registerChannels } from './channels.js'
import { registerForms } from './forms.js'
import { registerComponents } from './components.js'
import { registerWorklogs } from './worklogs.js'
import { registerAttachments } from './attachments.js'
import { registerFields } from './fields.js'
import { registerAccess } from './access.js'
import { registerLimits } from './limits.js'
import { registerReleases } from './releases.js'
import { registerReports } from './reports.js'
import { registerSprints } from './sprints.js'
import { registerBoards } from './boards.js'
import { registerViews } from './views.js'
import { registerSearch } from './search.js'
import { registerDiscussion } from './discussion.js'
import { registerIssues } from './issues.js'
import { registerProjects } from './projects.js'
import { registerJobs } from './jobs.js'
import { registerApprovals } from './approvals.js'
import { registerWorkflows } from './workflows.js'
import type { FastifyInstance } from 'fastify'
import { operations } from '../../../packages/contracts/src/catalog.js'
import { Routes } from './http.js'
import { registerIdentity } from './identity.js'
import type { Services } from './services.js'

export async function registerRoutes(router: FastifyInstance, services: Services) {
  const routes = new Routes(router, services)
  registerSandbox(routes)
  registerIdentity(routes)
  registerFederation(routes)
  registerScim(routes)
  registerAccess(routes)
  registerProjects(routes)
  registerDiscovery(routes)
  registerIdeas(routes)
  registerFeedback(routes)
  registerPortfolio(routes)
  registerPortfolioWork(routes)
  registerAiSettings(routes)
  registerAiSessions(routes)
  registerPortalDialogues(routes)
  registerServiceBrands(routes)
  registerAssetAql(routes)
  registerAssetImports(routes)
  registerAssets(routes)
  registerOpsIncidents(routes)
  registerOpsChanges(routes)
  registerOpsServices(routes)
  registerServiceUploads(routes)
  registerService(routes)
  registerQueues(routes)
  registerServiceChannels(routes)
  registerKnowledge(routes)
  registerDashboards(routes)
  registerSheets(routes)
  registerRules(routes)
  registerFeatures(routes)
  registerGoals(routes)
  registerPlans(routes)
  registerIntegrations(routes)
  registerChannels(routes)
  registerJobs(routes)
  registerWorkflows(routes)
  registerApprovals(routes)
  registerAttachments(routes)
  registerWorklogs(routes)
  registerComponents(routes)
  registerForms(routes)
  registerFields(routes)
  registerLimits(routes)
  registerBoards(routes)
  registerSprints(routes)
  registerReports(routes)
  registerReleases(routes)
  registerViews(routes)
  registerSearch(routes)
  registerDiscussion(routes)
  registerIssues(routes)
  for (const op of operations) {
    if (op.path.startsWith('/api/v1/') && !routes.installed.has(op.id))
      throw new Error('Unbound operation: ' + op.id)
  }
}
