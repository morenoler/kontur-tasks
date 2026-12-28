import type { FormDraft, FormInput, NewForm } from '../../../packages/contracts/src/forms.js'
import { formGrants } from './form-gate.js'
import {
  createForm,
  formList,
  linkForForm,
  publicPolicy,
  requireFormAdmin,
  setPublicPolicy,
  writeForm,
} from '../../../packages/domain/src/forms.js'
import { requireProject } from '../../../packages/domain/src/permissions.js'
import { Problem } from '../../../packages/domain/src/errors.js'
import { asResult, type Routes, type TenantContext } from './http.js'

export function registerForms(routes: Routes) {
  const { config } = routes.services
  const admin = ({ tx, actor, params }: TenantContext) => requireFormAdmin(tx, actor, params.id!)
  routes.tenant('form.policy', ({ tx, actor }) => publicPolicy(tx, actor))
  routes.tenant('form.configure', ({ tx, actor, body, version }) =>
    setPublicPolicy(tx, actor, (body as { enabled: boolean }).enabled, version),
  )
  routes.tenant('form.list', ({ tx, actor, secret, params, query }) =>
    formList(tx, actor, secret, params.id!, query as { limit?: number; cursor?: string }),
  )
  routes.tenant(
    'form.create',
    ({ tx, actor, body }) => createForm(tx, actor, body as NewForm),
    ({ tx, actor, body }) => requireProject(tx, actor, (body as NewForm).project_id, 'project.configure'),
  )
  routes.tenant('form.link', ({ tx, actor, params, secret }) => linkForForm(tx, actor, secret, params.id!))
  routes.tenant(
    'form.edit',
    ({ tx, actor, secret, params, body, version }) =>
      writeForm(tx, actor, secret, params.id!, { action: 'edit', body: body as FormDraft }, version),
    admin,
  )
  for (const action of ['publish', 'revoke'] as const) {
    routes.tenant(
      'form.' + action,
      ({ tx, actor, secret, params, version }) =>
        writeForm(tx, actor, secret, params.id!, { action }, version),
      admin,
    )
  }
  for (const op of ['form.read', 'form.submit']) {
    routes.add(op, async ({ req, reply, session, body, key, params }, operation) => {
      const access = formGrants.get(req)?.access
      if (!access) throw new Problem('NOT_FOUND')
      const anonymous = !session
        ? access.session(config.SESSION_SECRET, req.cookies.kontur_form, op === 'form.read')
        : undefined
      const reader = { trace_id: req.id, user_id: session?.user_id, anonymous }
      if (op === 'form.submit')
        return asResult(operation, await access.submit(reader, { key: key!, body: body as FormInput }))
      const schema = await access.read(reader)
      if (anonymous)
        reply.setCookie('kontur_form', anonymous, {
          path: '/api/v1/tenants/' + params.tenant_id + '/forms/' + params.id,
          httpOnly: true,
          sameSite: 'lax',
          secure: !config.local,
          maxAge: 86400,
        })
      return asResult(operation, schema)
    })
  }
}
