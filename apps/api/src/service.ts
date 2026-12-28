import type { Vote } from '../../../packages/contracts/src/approvals.js'
import {
  portalApprovals,
  portalApproval,
  voteOnPortal,
  portalVoters,
} from '../../../packages/domain/src/service-approvals.js'
import { attachExtraForm, submitExtraForm } from '../../../packages/domain/src/service-forms.js'
import type { Routes, TenantContext } from './http.js'
import type * as S from '../../../packages/contracts/src/service.js'
import {
  myPortals,
  requirePortal,
  requirePortalRequest,
  agentRequest,
  requireServiceAdmin,
} from '../../../packages/domain/src/service-access.js'
import { customerCatalog } from '../../../packages/domain/src/service-catalog.js'
import {
  getPortalRequest,
  getAgentRequest,
  customerRequests,
} from '../../../packages/domain/src/service-read.js'
import { createPortalRequest, replyPortalRequest } from '../../../packages/domain/src/service-requests.js'
import { replyAsAgent } from '../../../packages/domain/src/service-replies.js'
import { customerShare, agentShare } from '../../../packages/domain/src/service-share.js'
import {
  portalOwner,
  manageType,
  servicePortals,
  createPortal,
  editPortal,
  publishRequestType,
} from '../../../packages/domain/src/service-admin.js'
import {
  orgPortal,
  organizations,
  saveOrg,
  addProfile,
  listProfiles,
  getProfile,
  changeProfile,
  authorizeProfileEdit,
  profilePermissions,
} from '../../../packages/domain/src/service-profiles.js'

import { aiRuntime } from '../../../packages/adapters/src/ai-runtime.js'

const customer = ({ tx, actor, params }: TenantContext) =>
  requirePortalRequest(tx, actor, params.slug!, params.id!)
const admin = ({ tx, actor, params }: TenantContext) => portalOwner(tx, actor, params.id!, true)
const agent = ({ tx, actor, params }: TenantContext) => agentRequest(tx, actor, params.id!)
const org = ({ tx, actor, params }: TenantContext) => orgPortal(tx, actor, params.id!)
export function registerService(routes: Routes) {
  const runtime = aiRuntime(routes.services.config)
  routes.tenant('portal.list', ({ tx, actor }) => myPortals(tx, actor))
  routes.tenant('portal.catalog', ({ tx, actor, params }) =>
    customerCatalog(tx, actor, params.slug!, runtime),
  )
  routes.tenant('portal.requests', ({ tx, actor, params, secret, query }) =>
    customerRequests(tx, actor, secret, params.slug!, query as S.PortalQuery),
  )
  routes.tenant('portal.request', ({ tx, actor, params }) =>
    getPortalRequest(tx, actor, params.slug!, params.id!),
  )
  routes.tenant(
    'portal.create',
    ({ tx, actor, params, body }) => createPortalRequest(tx, actor, params.slug!, body as S.PortalCreation),
    ({ tx, actor, params }) => requirePortal(tx, actor, params.slug!),
  )
  routes.tenant(
    'portal.reply',
    ({ tx, actor, params, body }) =>
      replyPortalRequest(tx, actor, params.slug!, params.id!, body as S.PortalReply),
    customer,
  )
  routes.tenant(
    'portal.share',
    ({ tx, actor, params, body, version }) =>
      customerShare(tx, actor, params.slug!, params.id!, (body as S.ServiceShare).shared_org_id, version!),
    customer,
  )
  routes.tenant('service.portals', ({ tx, actor, params }) => servicePortals(tx, actor, params.id!))
  routes.tenant(
    'service.createPortal',
    ({ tx, actor, body, secret }) => createPortal(tx, actor, secret, body as S.NewPortal),
    ({ tx, actor, body }) => requireServiceAdmin(tx, actor, (body as S.NewPortal).project_id),
  )
  routes.tenant(
    'service.editPortal',
    ({ tx, actor, params, version, body }) =>
      editPortal(tx, actor, params.id!, body as S.PortalEdit, version!),
    admin,
  )
  routes.tenant(
    'service.createType',
    ({ tx, actor, params, body }) => publishRequestType(tx, actor, params.id!, body as S.ServiceTypeInput),
    admin,
  )
  routes.tenant(
    'service.updateType',
    async ({ tx, actor, params, body, version }) => {
      const row = await manageType(tx, actor, params.id!)
      return publishRequestType(tx, actor, row.portal_id, body as S.ServiceTypeInput, {
        id: row.id,
        version: version!,
      })
    },
    ({ tx, actor, params }) => manageType(tx, actor, params.id!),
  )
  routes.tenant('service.organizations', ({ tx, actor, params }) => organizations(tx, actor, params.id!))
  routes.tenant(
    'service.createOrganization',
    ({ tx, actor, params, body }) => saveOrg(tx, actor, params.id!, body as S.CustomerOrgEdit),
    admin,
  )
  routes.tenant(
    'service.editOrganization',
    async (ctx) =>
      saveOrg(ctx.tx, ctx.actor, (await org(ctx)).portal_id, ctx.body as S.CustomerOrgEdit, {
        id: ctx.params.id!,
        version: ctx.version!,
      }),
    org,
  )
  routes.tenant('service.profiles', ({ tx, actor, params, secret, query }) =>
    listProfiles(tx, actor, secret, params.id!, query as S.ProfileQuery),
  )
  routes.tenant('service.profile', ({ tx, actor, params }) => getProfile(tx, actor, params.id!))
  routes.tenant(
    'service.addProfile',
    ({ tx, actor, params, body }) => addProfile(tx, actor, params.id!, (body as { user_id: string }).user_id),
    admin,
  )
  routes.tenant(
    'service.editProfile',
    ({ tx, actor, params, body, version }) =>
      changeProfile(tx, actor, params.id!, version!, body as S.CustomerProfileEdit),
    ({ tx, actor, params, body }) =>
      authorizeProfileEdit(tx, actor, params.id!, body as S.CustomerProfileEdit),
  )
  routes.tenant('service.profileGrants', ({ tx, actor, params }) => profilePermissions(tx, actor, params.id!))
  routes.tenant(
    'service.setProfileGrants',
    ({ tx, actor, params, body }) => profilePermissions(tx, actor, params.id!, body as S.ProfileGrants),
    admin,
  )
  routes.tenant('service.request', ({ tx, actor, params }) => getAgentRequest(tx, actor, params.id!))
  routes.tenant(
    'service.reply',
    async ({ tx, actor, params, body }) => ({
      id: await replyAsAgent(tx, actor, params.id!, body as S.ServiceResponse),
    }),
    agent,
  )
  routes.tenant(
    'service.share',
    ({ tx, actor, params, body, version }) =>
      agentShare(tx, actor, params.id!, body as S.ServiceShare, version!),
    agent,
  )

  routes.tenant('portal.approvals', ({ tx, actor, params, secret, query }) =>
    portalApprovals(tx, actor, secret, params.slug!, query as S.PortalQuery),
  )
  routes.tenant('portal.approval', ({ tx, actor, params }) =>
    portalApproval(tx, actor, params.slug!, params.id!),
  )
  routes.tenant(
    'portal.vote',
    ({ tx, actor, params, body, version }) =>
      voteOnPortal(tx, actor, params.slug!, params.id!, body as Vote, version!),
    ({ tx, actor, params }) => portalApproval(tx, actor, params.slug!, params.id!),
  )
  routes.tenant('service.voters', ({ tx, actor, params }) => portalVoters(tx, actor, params.id!))
  routes.tenant(
    'service.attachForm',
    ({ tx, actor, params, body, version }) =>
      attachExtraForm(tx, actor, params.id!, body as S.ExtraForm, version!),
    agent,
  )
  routes.tenant(
    'service.answerForm',
    ({ tx, actor, params, body, version }) =>
      submitExtraForm(tx, actor, params.id!, params.form_id!, body as S.PortalAnswer, version!),
    agent,
  )
  routes.tenant(
    'portal.answerForm',
    ({ tx, actor, params, body, version }) =>
      submitExtraForm(tx, actor, params.id!, params.form_id!, body as S.PortalAnswer, version!, params.slug!),
    customer,
  )
}
