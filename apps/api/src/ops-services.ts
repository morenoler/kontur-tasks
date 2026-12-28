import type {
  OpsServiceInput,
  OpsServiceQuery,
  OpsResponderQuery,
  OnCallShiftInput,
  OnCallQuery,
} from '../../../packages/contracts/src/ops-services.js'
import {
  requireOpsAdmin,
  requireOpsService,
  listOpsResponders,
  listOpsServices,
  getOpsService,
  opsImpact,
  saveOpsService,
} from '../../../packages/domain/src/ops-services.js'
import {
  requireShiftAdmin,
  listOnCallShifts,
  saveOnCallShift,
  deleteOnCallShift,
  onCallDuty,
} from '../../../packages/domain/src/ops-shifts.js'
import { incidentEscalations } from '../../../packages/domain/src/ops-escalations.js'
import type { Routes, TenantContext } from './http.js'

const shiftAdmin = ({ tx, actor, params }: TenantContext) => requireShiftAdmin(tx, actor, params.id!)
export function registerOpsServices(routes: Routes) {
  routes.tenant('opsService.list', ({ tx, actor, secret, query }) =>
    listOpsServices(tx, actor, secret, query as OpsServiceQuery),
  )
  routes.tenant('opsService.responders', ({ tx, actor, secret, query }) =>
    listOpsResponders(tx, actor, secret, query as OpsResponderQuery),
  )
  routes.tenant('opsService.get', ({ tx, actor, params }) => getOpsService(tx, actor, params.id!))
  routes.tenant('opsService.impact', ({ tx, actor, secret, params, query }) =>
    opsImpact(tx, actor, secret, params.id!, query as OpsServiceQuery),
  )
  routes.tenant(
    'opsService.create',
    ({ tx, actor, body }) => saveOpsService(tx, actor, body as OpsServiceInput),
    ({ tx, actor, body }) => requireOpsAdmin(tx, actor, (body as OpsServiceInput).project_id),
  )
  routes.tenant(
    'opsService.update',
    ({ tx, actor, params, body, version }) =>
      saveOpsService(tx, actor, body as OpsServiceInput, params.id!, version),
    ({ tx, actor, params }) => requireOpsService(tx, actor, params.id!, 'manage'),
  )
  routes.tenant('opsService.shifts', ({ tx, actor, secret, params, query }) =>
    listOnCallShifts(tx, actor, secret, params.id!, query as OnCallQuery),
  )
  routes.tenant(
    'opsService.addShift',
    ({ tx, actor, params, body }) => saveOnCallShift(tx, actor, params.id!, body as OnCallShiftInput),
    shiftAdmin,
  )
  routes.tenant(
    'opsService.editShift',
    ({ tx, actor, params, body, version }) =>
      saveOnCallShift(tx, actor, params.id!, body as OnCallShiftInput, params.shift_id!, version),
    shiftAdmin,
  )
  routes.tenant(
    'opsService.deleteShift',
    ({ tx, actor, params, version }) => deleteOnCallShift(tx, actor, params.id!, params.shift_id!, version),
    shiftAdmin,
  )
  routes.tenant('opsService.duty', ({ tx, actor, params, query }) =>
    onCallDuty(tx, actor, params.id!, (query as { at?: string }).at),
  )
  routes.tenant('opsService.escalations', ({ tx, actor, params }) =>
    incidentEscalations(tx, actor, params.id!),
  )
}
