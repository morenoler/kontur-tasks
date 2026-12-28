import type { NewPortal } from '../../../packages/contracts/src/service.js'
import type { ProfileRoleInput } from '../../../packages/contracts/src/service-brands.js'
import { createPortal } from '../../../packages/domain/src/service-admin.js'
import { organizationOptions } from '../../../packages/domain/src/service-profiles.js'
import { requireServiceAdmin } from '../../../packages/domain/src/service-access.js'
import {
  brandAdmin,
  brandRoute,
  rolePolicy,
  setRolePolicy,
} from '../../../packages/domain/src/service-brands.js'
import type { Routes } from './http.js'

export function registerServiceBrands(routes: Routes) {
  routes.tenant('service.organizationOptions', ({ tx, actor, params }) =>
    organizationOptions(tx, actor, params.id!),
  )
  routes.tenant(
    'service.createBrand',
    ({ tx, actor, body, secret }) => createPortal(tx, actor, secret, body as NewPortal),
    ({ tx, actor, body }) => requireServiceAdmin(tx, actor, (body as NewPortal).project_id),
  )
  routes.tenant('service.brandRoute', ({ tx, actor, params, query }) =>
    brandRoute(tx, actor, params.id!, (query as { service_name: string }).service_name),
  )
  routes.tenant('service.profileRoles', ({ tx, actor, params }) => rolePolicy(tx, actor, params.id!))
  routes.tenant(
    'service.setProfileRoles',
    ({ tx, actor, params, body, version }) =>
      setRolePolicy(tx, actor, params.id!, body as ProfileRoleInput, version),
    ({ tx, actor, params }) => brandAdmin(tx, actor, params.id!),
  )
}
