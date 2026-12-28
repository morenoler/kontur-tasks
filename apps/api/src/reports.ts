import type { ReportItems, ReportQuery } from '../../../packages/contracts/src/reports.js'
import { queryReport, reportItems, reportResult } from '../../../packages/domain/src/report-runs.js'
import { sourceAccess } from '../../../packages/domain/src/report-source.js'
import type { Routes } from './http.js'
export function registerReports(routes: Routes) {
  routes.tenant(
    'report.query',
    ({ tx, actor, body }) => queryReport(tx, actor, body as ReportQuery),
    ({ tx, actor, body, key }) => (key ? sourceAccess(tx, actor, body as ReportQuery) : undefined),
  )
  routes.tenant('report.result', ({ tx, actor, params }) => reportResult(tx, actor, params.id!))
  routes.tenant('report.items', ({ tx, actor, secret, params, query }) =>
    reportItems(tx, actor, secret, params.id!, query as ReportItems),
  )
}
