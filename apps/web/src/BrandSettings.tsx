import { Route } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { ServicePortal, ProfileGrants } from '../../../packages/contracts/src/service.js'
import type {
  BrandRoute,
  ProfileRolePolicy,
  ProfileRoleInput,
} from '../../../packages/contracts/src/service-brands.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { ServiceQueue } from '../../../packages/contracts/src/service-queues.js'
import { grantFor, profileFields, type Grant } from './brand-model'
import { brandText } from './brand-text'
import { customerText } from './customers-text'
import { useText } from './locale'
import { useProject } from './project-context'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { InputField, SelectField, CheckField, useServiceQuery } from './service-common'
import { Problem, Submit } from './ui'
import { Loading } from './frame'

function Target({ route }: { route: BrandRoute }) {
  const t = useText(brandText)
  const { path } = useSite()
  const project = useProject(route.project_id)
  const queues = usePages<ServiceQueue>(
    '/service/queues?project_id=' + route.project_id + '&limit=100',
    project.isSuccess,
  )
  const current = queues.isSuccess ? queues.items.find((row) => row.id === route.queue_id) : undefined
  return (
    <div className="svc-stack" aria-live="polite">
      <strong>{t(route.fallback ? 'fallback' : 'matched')}</strong>
      <div className="svc-line">
        {project.isSuccess ? (
          <Link className="svc-link" to={path('/p/' + project.data.key + '/queues?queue=' + route.queue_id)}>
            {project.data.key} · {project.data.name}
          </Link>
        ) : (
          <span>
            {t('project')} · {route.project_id}
          </span>
        )}
        <span>
          {t('queue')} · {current?.name ?? route.queue_id}
        </span>
      </div>
    </div>
  )
}

export function BrandPreview({ portal }: { portal: ServicePortal }) {
  const t = useText(brandText)
  const [name, setName] = useState('')
  const [query, run] = useState('')
  const preview = useServiceQuery<BrandRoute>(
    '/service/brands/' + portal.brand_id + '/route?service_name=' + encodeURIComponent(query),
    !!query,
  )
  return (
    <section className="svc-panel svc-stack" aria-label={t('preview')}>
      <h3>{t('preview')}</h3>
      <p className="field-hint">{t('previewHint')}</p>
      <form
        className="svc-line"
        onSubmit={(event) => {
          event.preventDefault()
          if (!name.trim()) return
          if (query === name.trim()) void preview.refetch()
          else run(name.trim())
        }}
      >
        <InputField
          label={t('name')}
          value={name}
          onChange={(v) => {
            setName(v)
            run('')
          }}
          required
          maxLength={120}
        />
        <button type="submit" className="button" disabled={!name.trim() || preview.isFetching}>
          <Route size={16} aria-hidden />
          {t('check')}
        </button>
      </form>
      {query &&
        (preview.isError ? (
          <Problem reason={preview.error} retry={() => void preview.refetch()} />
        ) : preview.isPending ? (
          <Loading />
        ) : (
          <Target route={preview.data} />
        ))}
    </section>
  )
}

function Rights({
  title,
  grant,
  override,
  change,
  toggle,
}: {
  title: string
  grant: Grant
  override?: boolean
  change: (grant: Grant) => void
  toggle?: (checked: boolean) => void
}) {
  const t = useText(customerText),
    labels = useText(brandText)
  return (
    <fieldset className="svc-group">
      <legend>{title}</legend>
      <div className="svc-line">
        {toggle && <CheckField label={labels('override')} checked={!!override} onChange={toggle} />}
        <CheckField
          label={t('read')}
          checked={grant.can_read}
          disabled={override === false}
          onChange={(can_read) => change({ ...grant, can_read })}
        />
        <CheckField
          label={t('write')}
          checked={grant.can_write}
          disabled={override === false || grant.field === 'requests'}
          onChange={(can_write) => change({ ...grant, can_write })}
        />
      </div>
    </fieldset>
  )
}

function Roles({ initial, path }: { initial: ProfileRolePolicy; path: string }) {
  const t = useText(brandText),
    fields = useText(customerText)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const [data, setData] = useState<ProfileRoleInput['data']>(initial.data)
  const save = useCommand(async () => {
    await refresh(path, '/service/profiles', '/service/portals')
    notify(t('saved'))
  })
  const changed = JSON.stringify(data) !== JSON.stringify(initial.data)
  return (
    <section className="svc-panel svc-stack" aria-label={t('roles')}>
      <h3>{t('roles')}</h3>
      <p className="field-hint">{t('roleHint')}</p>
      <form
        className="svc-stack"
        onSubmit={(event) => {
          event.preventDefault()
          if (changed && !save.isPending)
            save.mutate({ path, options: { method: 'PUT', version: initial.version, body: { data } } })
        }}
      >
        <div className="svc-grid">
          {data.map((row) => (
            <div key={row.role} className="svc-stack">
              {row.grants.map((grant) => (
                <Rights
                  key={grant.field}
                  title={t(row.role) + ' · ' + fields(grant.field)}
                  grant={grant}
                  change={(next) =>
                    setData(
                      data.map((item) =>
                        item !== row
                          ? item
                          : {
                              ...item,
                              grants: item.grants.map((old) => (old.field === next.field ? next : old)),
                            },
                      ),
                    )
                  }
                />
              ))}
            </div>
          ))}
        </div>
        {save.isError && <Problem reason={save.error} />}
        <Submit busy={save.isPending} disabled={!changed}>
          {t('save')}
        </Submit>
      </form>
    </section>
  )
}

function Exceptions({
  userId,
  path,
  initial,
  role,
}: {
  userId: string
  path: string
  initial: Grant[]
  role: Grant[]
}) {
  const t = useText(brandText),
    fields = useText(customerText)
  const [grants, setGrants] = useState<Grant[]>(initial)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const save = useCommand(async () => {
    await refresh('/service/portals', '/service/profiles')
    notify(t('saved'))
  })
  const changed = JSON.stringify(initial) !== JSON.stringify(grants)
  return (
    <form
      className="svc-stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (changed && !save.isPending)
          save.mutate({ path, options: { method: 'PUT', body: { user_id: userId, grants } } })
      }}
    >
      <p className="field-hint">{t('customHint')}</p>
      <div className="svc-grid">
        {profileFields.map((field) => {
          const row = grantFor(field, role, grants)
          return (
            <Rights
              key={field}
              title={fields(field)}
              grant={row}
              override={grants.some((item) => item.field === field)}
              toggle={(enabled) =>
                setGrants(enabled ? [...grants, row] : grants.filter((item) => item.field !== field))
              }
              change={(next) => setGrants(grants.map((item) => (item.field === field ? next : item)))}
            />
          )
        })}
      </div>
      {save.isError && <Problem reason={save.error} />}
      <Submit busy={save.isPending} disabled={!changed}>
        {t('save')}
      </Submit>
    </form>
  )
}
export function BrandPermissions({ portal, project }: { portal: ServicePortal; project: ProjectDetail }) {
  const t = useText(brandText),
    fields = useText(customerText)
  const path = '/service/portals/' + portal.id + '/grants'
  const roles = '/service/brands/' + portal.brand_id + '/profile-roles'
  const policy = useServiceQuery<ProfileRolePolicy>(roles)
  const agents = project.members.filter((m) => m.role === 'agent')
  const personal = useServiceQuery<{ data: ProfileGrants[] }>(path, agents.length > 0)
  const [selected, select] = useState('')
  const active = agents.find((m) => m.id === selected) ?? agents[0]
  if (policy.isError) return <Problem reason={policy.error} retry={() => void policy.refetch()} />
  if (policy.isPending) return <Loading />
  const inherited = policy.data.data.find((item) => item.role === 'agent')?.grants ?? []
  const current = personal.data?.data.find((row) => row.user_id === active?.id)?.grants ?? []
  return (
    <div className="svc-stack">
      <Roles path={roles} initial={policy.data} key={policy.data.version} />
      <section className="svc-panel svc-stack" aria-label={t('custom')}>
        <h3>{t('custom')}</h3>
        {!active ? (
          <p className="field-hint">{fields('noAgents')}</p>
        ) : (
          <>
            <SelectField label={fields('agent')} value={active.id} onChange={select}>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </SelectField>
            {personal.isError ? (
              <Problem reason={personal.error} retry={() => void personal.refetch()} />
            ) : personal.isPending ? (
              <Loading />
            ) : (
              <Exceptions
                key={active.id + JSON.stringify(current)}
                userId={active.id}
                path={path}
                initial={current}
                role={inherited}
              />
            )}
          </>
        )}
      </section>
    </div>
  )
}
