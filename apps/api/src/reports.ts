import type { ReportItems, ReportQuery } from '../../../packages/contracts/src/reports.js'
import { queryReport, reportItems } from '../../../packages/domain/src/report-runs.js'
import type { Routes } from './http.js'
export function registerReports(routes: Routes) {
  routes.tenant('report.query', ({ tx, actor, body }) => queryReport(tx, actor, body as ReportQuery))
  routes.tenant('report.items', ({ tx, actor, secret, params, query }) =>
    reportItems(tx, actor, secret, params.id!, query as ReportItems),
  )
}
