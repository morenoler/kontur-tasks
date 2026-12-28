import type {
  DashboardInput,
  DashboardList,
  DashboardUpdate,
  LayoutReview,
} from '../../../packages/contracts/src/dashboards.js'
import {
  getDashboard,
  listDashboards,
  reviewLayout,
  visibleDashboard,
} from '../../../packages/domain/src/dashboard-read.js'
import {
  createDashboard,
  updateDashboard,
  deleteDashboard,
} from '../../../packages/domain/src/dashboard-write.js'
import type { Routes } from './http.js'

export function registerDashboards(routes: Routes) {
  routes.tenant('dashboard.list', ({ tx, actor, query, secret }) =>
    listDashboards(tx, actor, secret, query as DashboardList),
  )
  routes.tenant('dashboard.get', ({ tx, actor, params }) => getDashboard(tx, actor, params.id!))
  routes.tenant('dashboard.review', ({ tx, actor, params, body }) =>
    reviewLayout(tx, actor, params.id!, body as LayoutReview),
  )
  routes.tenant('dashboard.create', ({ tx, actor, body }) =>
    createDashboard(tx, actor, body as DashboardInput),
  )
  routes.tenant(
    'dashboard.update',
    ({ tx, actor, params, version, body }) =>
      updateDashboard(tx, actor, params.id!, body as DashboardUpdate, version),
    ({ tx, actor, params }) => visibleDashboard(tx, actor, params.id!),
  )
  routes.tenant('dashboard.delete', ({ tx, actor, params, version }) =>
    deleteDashboard(tx, actor, params.id!, version),
  )
}
