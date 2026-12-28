import { Copy, PanelsTopLeft, Save, Trash2, UserRoundPlus, X } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type {
  Dashboard,
  DashboardGrant,
  DashboardInput,
  DashboardUpdate,
} from '../../../packages/contracts/src/dashboards.js'
import type { Member, Project } from '../../../packages/contracts/src/types.js'
import { layouts } from './analytics-model'
import { dashboardText } from './dashboard-text'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { hasProjectPermission } from './projects'
import { canReadTeam } from './organization'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'

function Grants({
  owner,
  values,
  set,
}: {
  owner: string
  values: DashboardGrant[]
  set: (rows: DashboardGrant[]) => void
}) {
  const t = useText(dashboardText)
  const { tenant } = useSite()
  const members = usePages<Member>('/members?limit=100', canReadTeam(tenant.role))
  const [person, choose] = useState('')
  const available = members.items.filter(
    (m) =>
      m.state === 'ACTIVE' &&
      m.role !== 'customer' &&
      m.user_id !== owner &&
      !values.some((v) => v.subject_id === m.user_id),
  )
  const names = new Map(members.items.map((m) => [m.user_id, m.name]))
  return (
    <fieldset className="dashboard-box">
      <legend>{t('grants')}</legend>
      <p className="small muted">{t('accessHint')}</p>
      {members.isError && <Problem reason={members.error} retry={() => void members.refetch()} />}
      <div className="dashboard-pair">
        <select
          className="control"
          aria-label={t('choose')}
          value={person}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">{t('choose')}</option>
          {available.map((m) => (
            <option key={m.user_id} value={m.user_id}>
              {m.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="button"
          disabled={!available.some((m) => m.user_id === person) || values.length >= 500}
          onClick={() => {
            set([...values, { subject_id: person, role: 'VIEW' }])
            choose('')
          }}
        >
          <UserRoundPlus size={16} aria-hidden />
          {t('add')}
        </button>
      </div>
      <More list={members} />
      {!!values.length && (
        <ul className="dashboard-people">
          {values.map(({ subject_id, role }) => {
            const name = names.get(subject_id) ?? subject_id.slice(0, 8)
            return (
              <li key={subject_id}>
                <span>{name}</span>
                <select
                  aria-label={t('access') + ' · ' + name}
                  className="control"
                  value={role}
                  onChange={(e) => {
                    const role = e.target.value as DashboardGrant['role']
                    set(values.map((g) => (g.subject_id === subject_id ? { subject_id, role } : g)))
                  }}
                >
                  <option value="VIEW">{t('VIEW')}</option>
                  <option value="EDIT">{t('EDIT')}</option>
                </select>
                <button
                  className="icon-button"
                  aria-label={t('revoke') + ' · ' + name}
                  type="button"
                  onClick={() => set(values.filter((g) => g.subject_id !== subject_id))}
                >
                  <X size={17} aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </fieldset>
  )
}

export function DashboardProperties({
  mode,
  current,
  close,
  projectId,
}: {
  mode: 'create' | 'settings' | 'copy'
  current?: Dashboard
  close: () => void
  projectId?: string
}) {
  const t = useText(dashboardText)
  const { path, session, notify } = useSite()
  const navigate = useNavigate()
  const invalidate = useInvalidate()
  const refreshAccess = useRefreshAccess()
  const [initial] = useState(current)
  const edit = mode === 'settings' ? initial : undefined
  const [name, rename] = useState(() =>
    mode === 'copy' ? (t('copySuffix') + ' · ' + initial?.name).slice(0, 160) : (edit?.name ?? ''),
  )
  const [visibility, share] = useState<Dashboard['visibility']>(
    edit?.visibility ?? (projectId ? 'PROJECT' : 'PRIVATE'),
  )
  const [project, setProject] = useState(edit?.project_id ?? projectId ?? '')
  const [grants, setGrants] = useState<DashboardGrant[]>(edit?.grants ?? [])
  const canShare = !edit || (edit.role === 'OWNER' && !edit.is_default)
  const projects = usePages<Project>(
    '/projects?limit=100',
    canShare && visibility === 'PROJECT' && mode !== 'copy',
  )
  const sharing =
    canShare &&
    edit &&
    (edit.visibility !== visibility ||
      (visibility === 'PROJECT' && edit.project_id !== project) ||
      (visibility === 'SHARED' && JSON.stringify(grants) !== JSON.stringify(edit.grants ?? [])))
  const save = useCommand<Dashboard>(async (data) => {
    close()
    if (sharing) await refreshAccess()
    else await invalidate('/dashboards')
    navigate(path('/dashboards/' + data.id))
    notify(t('saved'))
  })
  const blocked =
    save.isPending ||
    !name.trim() ||
    (mode !== 'copy' &&
      canShare &&
      ((visibility === 'PROJECT' && !project) || (visibility === 'SHARED' && !grants.length)))
  const stale = failure(save.error).status === 412 || (!!edit && edit.version !== current?.version)
  return (
    <Dialog
      title={t(mode === 'settings' && !canShare ? 'rename' : mode)}
      busy={save.isPending}
      onClose={close}
    >
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (blocked || stale) return
          const props = {
            name: name.trim(),
            visibility,
            project_id: visibility === 'PROJECT' ? project : null,
            ...(visibility === 'SHARED' ? { grants } : {}),
          }
          if (edit) {
            const body: DashboardUpdate = sharing ? props : { name: name.trim() }
            save.mutate({
              path: '/dashboards/' + edit.id,
              options: { method: 'PUT', version: edit.version, body },
            })
          } else {
            const body: DashboardInput =
              mode === 'copy' && initial
                ? { name: name.trim(), copy_from_id: initial.id }
                : { ...props, widgets: [] }
            save.mutate({ path: '/dashboards', options: { method: 'POST', body } })
          }
        }}
      >
        <label className="field">
          {t('name')}
          <input
            className="control"
            data-focus
            required
            maxLength={160}
            value={name}
            onChange={(e) => rename(e.target.value)}
          />
        </label>
        {mode === 'copy' ? (
          <p className="muted small">{t('copyHint')}</p>
        ) : (
          canShare && (
            <>
              <label className="field">
                {t('access')}
                <select
                  className="control"
                  value={visibility}
                  onChange={(e) => share(e.target.value as Dashboard['visibility'])}
                >
                  {layouts.map((v) => (
                    <option key={v} value={v}>
                      {t(v)}
                    </option>
                  ))}
                </select>
              </label>
              {visibility === 'PROJECT' && (
                <>
                  <label className="field">
                    {t('project')}
                    <select
                      className="control"
                      required
                      value={project}
                      onChange={(e) => setProject(e.target.value)}
                    >
                      <option value="">{t('selectProject')}</option>
                      {projects.items
                        .filter((p) => hasProjectPermission(p, 'project.configure'))
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.key} · {p.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  {projects.isError && (
                    <Problem reason={projects.error} retry={() => void projects.refetch()} />
                  )}{' '}
                  <More list={projects} />
                  <p className="muted small">{t('readProject')}</p>
                </>
              )}
              {visibility === 'SHARED' && (
                <Grants owner={edit?.owner_id ?? session.user.id} values={grants} set={setGrants} />
              )}
            </>
          )
        )}
        {stale ? (
          <p role="alert" className="field-error">
            {t('stale')}
          </p>
        ) : (
          save.isError && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel disabled={save.isPending} onClick={close} />
          <Submit
            busy={save.isPending}
            disabled={blocked || stale}
            icon={mode === 'settings' ? Save : mode === 'copy' ? Copy : PanelsTopLeft}
          >
            {t(mode === 'settings' ? 'submit' : mode)}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function RemoveDashboard({ current, close }: { current: Dashboard; close: () => void }) {
  const [initial] = useState(current)
  const t = useText(dashboardText)
  const { locale } = useLocale()
  const { notify, path } = useSite()
  const navigate = useNavigate()
  const refreshAccess = useRefreshAccess()
  const remove = useCommand(async () => {
    close()
    navigate(path('/dashboards'), { replace: true })
    await refreshAccess()
    notify(t('removed'))
  })
  const stale = initial.version !== current.version || failure(remove.error).status === 412
  return (
    <Dialog title={t('remove')} size="small" onClose={close} busy={remove.isPending}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!stale && !remove.isPending)
            remove.mutate({
              path: '/dashboards/' + initial.id,
              options: { method: 'DELETE', version: initial.version },
            })
        }}
      >
        <strong>{initial.name}</strong>
        <p>{t('removeHint')}</p>
        <ul>
          <li>
            {t('removeWidgets')} · {initial.widgets.length.toLocaleString(locale)}
          </li>
          {initial.visibility === 'SHARED' && initial.grants && (
            <li>
              {t('removeShares')} · {initial.grants.length.toLocaleString(locale)}
            </li>
          )}
        </ul>
        {stale ? (
          <p role="alert" className="field-error">
            {t('stale')}
          </p>
        ) : (
          remove.isError && <Problem reason={remove.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={remove.isPending} />
          <Submit danger busy={remove.isPending} disabled={stale} icon={Trash2}>
            {t('remove')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
