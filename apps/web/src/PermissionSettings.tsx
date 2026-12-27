import { useQuery } from '@tanstack/react-query'
import { ListChecks, Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Member, Person, ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { AccessSubject } from '../../../packages/contracts/src/access.js'
import { delegatedRoles, projectActions } from '../../../packages/contracts/src/project-actions.js'
import type {
  NamedSubject,
  PermissionScheme,
  PolicyGrant,
  PolicyInput,
  RoleBinding,
} from '../../../packages/contracts/src/policy.js'
import { accessText } from './access-text'
import { Loading } from './frame'
import { failure } from './identity'
import { common, useText } from './locale'
import { actionLabels, policyText } from './policy-text'
import { projectText } from './project-text'
import { Cancel, Dialog, More, Problem, requireConfirmation, Submit } from './ui'
import { useCommand, usePages, useRefreshAccess, useSite } from './work-context'
import './styles/access.css'

const scope = (id: string) => '/projects/' + id + '/permission-scheme'
const keyOf = (who: AccessSubject) =>
  'user_id' in who ? 'user.' + who.user_id : 'group_id' in who ? 'group.' + who.group_id : 'role.' + who.role
const recordKey = (entry: RoleBinding | PolicyGrant) =>
  keyOf(entry.subject) + '.' + ('action' in entry ? entry.effect + '.' + entry.action : entry.role)
const asPolicy = (item: PermissionScheme): PolicyInput => ({ bindings: item.bindings, grants: item.grants })
const roleOptions = [...delegatedRoles, 'guest'] as const

function Editor({ current, close }: { current: PermissionScheme; close: () => void }) {
  const t = useText(policyText)
  const actionText = useText(actionLabels)
  const roles = useText(projectText)
  const access = useText(accessText)
  const base = useText(common)
  const { api, key, notify } = useSite()
  const refresh = useRefreshAccess()
  const [start] = useState(current)
  const [draft, setDraft] = useState(() => asPolicy(start))
  const [version, setVersion] = useState(String(start.version))
  const [review, setReview] = useState(false)
  const [role, setRole] = useState<RoleBinding['role']>('member')
  const [action, setAction] = useState<PolicyGrant['action']>('issue.edit')
  const [effect, setEffect] = useState<PolicyGrant['effect']>('DENY')
  const [recipient, setRecipient] = useState('')
  const [subject, setSubject] = useState('')
  const path = scope(start.project_id)
  const reading = useQuery({
    queryKey: [...key, path, version],
    enabled: false,
    queryFn: ({ signal }) => api.request<PermissionScheme>(path + '?version=' + version, { signal }),
  })
  const save = useCommand<PermissionScheme>(async (result) => {
    await refresh(true)
    close()
    notify(t('saved') + ' · ' + t('version') + ' ' + result.version)
  })
  const groups = usePages<Person>('/projects/' + start.project_id + '/access-groups?limit=100')
  const people = usePages<Member>('/members?limit=100')
  const named: { subject: NamedSubject; name: string; group: string; guest: boolean }[] = [
    ...groups.items.map((g) => ({
      subject: { group_id: g.id },
      name: g.name,
      group: access('groups'),
      guest: false,
    })),
    ...people.items
      .filter((u) => u.state === 'ACTIVE' && u.role !== 'customer')
      .map((u) => ({
        subject: { user_id: u.user_id },
        name: u.name,
        group: access('people'),
        guest: u.role === 'guest',
      })),
  ]
  const subjects = [
    ...named,
    ...roleOptions.map((role) => ({
      subject: { role },
      name: roles(role),
      group: access('roles'),
      guest: false,
    })),
  ]
  const targets = named.filter((o) => !o.guest)
  const display = (s: AccessSubject) => {
    const match = subjects.find((o) => keyOf(o.subject) === keyOf(s))
    return match ? match.group + ' · ' + match.name : t('unknown') + ' · ' + keyOf(s).split('.')[1]
  }
  function select(options: typeof subjects) {
    return (
      <>
        <option value="">{t('select')}</option>
        {[...new Set(options.map((o) => o.group))].map((group) => (
          <optgroup key={group} label={group}>
            {options
              .filter((o) => o.group === group)
              .map((o) => (
                <option key={keyOf(o.subject)} value={keyOf(o.subject)}>
                  {o.name}
                </option>
              ))}
          </optgroup>
        ))}
      </>
    )
  }
  const who = targets.find((o) => keyOf(o.subject) === recipient)?.subject
  const target = subjects.find((o) => keyOf(o.subject) === subject)?.subject
  const binding = who && { subject: who, role }
  const grant = target && { subject: target, action, effect }
  const duplicate = (entry: RoleBinding | PolicyGrant) =>
    [...draft.bindings, ...draft.grants].some((e) => recordKey(e) === recordKey(entry))
  const changed = JSON.stringify(draft) !== JSON.stringify(asPolicy(start))
  const stale = start.version !== current.version || failure(save.error).status === 412
  const pending = save.isPending || reading.isFetching
  const entries = [...draft.bindings, ...draft.grants]
  const v = Number(version)
  const canLoad = Number.isInteger(v) && v > 0 && v <= current.version
  return (
    <Dialog title={t('heading')} onClose={close} busy={pending} size="wide">
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!changed || pending || stale) return
          if (!review) {
            setReview(true)
            return
          }
          save.mutate({ path, options: { method: 'PUT', version: start.version, body: draft } })
        }}
      >
        <p className="muted">
          {t('current')} · {current.version}
        </p>
        {review ? (
          <p className="note">{t('recheck')}</p>
        ) : (
          <>
            <p>{t('hint')}</p>
            {start.version > 1 && (
              <div className="policy-line">
                <label className="field">
                  {t('previous')}
                  <input
                    className="control"
                    type="number"
                    min={1}
                    max={start.version}
                    value={version}
                    onChange={(e) => setVersion(e.target.value)}
                    disabled={pending}
                  />
                </label>
                <button
                  type="button"
                  className="button"
                  disabled={pending || !canLoad}
                  onClick={async () => {
                    const result = await reading.refetch()
                    if (result.isSuccess) setDraft(asPolicy(result.data))
                  }}
                >
                  {t('load')}
                </button>
                <span className="field-hint">{t('restore')}</span>
              </div>
            )}
            {reading.isError && <Problem reason={reading.error} />}
            {groups.isError && <Problem reason={groups.error} retry={() => void groups.refetch()} />}
            {people.isError && <Problem reason={people.error} retry={() => void people.refetch()} />}
            <More list={groups} />
            <More list={people} />
            <fieldset className="policy-box" disabled={pending}>
              <legend>{t('roles')}</legend>
              <div className="policy-line">
                <label className="field">
                  {t('target')}
                  <select
                    className="control"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                  >
                    {select(targets)}
                  </select>
                </label>
                <label className="field">
                  {roles('projectRole')}
                  <select
                    className="control"
                    value={role}
                    onChange={(e) => setRole(e.target.value as RoleBinding['role'])}
                  >
                    {delegatedRoles.map((r) => (
                      <option key={r} value={r}>
                        {roles(r)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="button"
                  type="button"
                  disabled={!binding || duplicate(binding)}
                  onClick={() => {
                    if (!binding) return
                    setDraft({ ...draft, bindings: [...draft.bindings, binding] })
                    setRecipient('')
                  }}
                >
                  <Plus aria-hidden size={16} />
                  {t('addRole')}
                </button>
              </div>
              {binding && duplicate(binding) && <span className="field-hint">{t('duplicate')}</span>}
            </fieldset>
            <fieldset className="policy-box" disabled={pending}>
              <legend>{t('grants')}</legend>
              <div className="policy-line">
                <label className="field">
                  {t('subject')}
                  <select className="control" value={subject} onChange={(e) => setSubject(e.target.value)}>
                    {select(subjects)}
                  </select>
                </label>
                <label className="field">
                  {t('action')}
                  <select
                    className="control"
                    value={action}
                    onChange={(e) => setAction(e.target.value as PolicyGrant['action'])}
                  >
                    {projectActions.map((a) => (
                      <option key={a} value={a}>
                        {actionText(a)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="policy-line">
                <label className="field">
                  {t('effect')}
                  <select
                    className="control"
                    value={effect}
                    onChange={(e) => setEffect(e.target.value as PolicyGrant['effect'])}
                  >
                    <option value="DENY">{t('DENY')}</option>
                    <option value="ALLOW">{t('ALLOW')}</option>
                  </select>
                </label>
                <button
                  className="button"
                  type="button"
                  disabled={!grant || duplicate(grant)}
                  onClick={() => {
                    if (!grant) return
                    setDraft({ ...draft, grants: [...draft.grants, grant] })
                    setSubject('')
                  }}
                >
                  <Plus aria-hidden size={16} />
                  {t('addRule')}
                </button>
              </div>
              {grant && duplicate(grant) && <span className="field-hint">{t('duplicate')}</span>}
            </fieldset>
          </>
        )}
        {!entries.length && <p className="muted">{t('default')}</p>}
        {entries.length > 0 && (
          <ul className="policy-entries">
            {entries.map((entry) => {
              const what =
                'action' in entry ? t(entry.effect) + ' · ' + actionText(entry.action) : roles(entry.role)
              const who = display(entry.subject)
              return (
                <li key={recordKey(entry)}>
                  <div>
                    <strong>{who}</strong>
                    <span className={'action' in entry && entry.effect === 'DENY' ? 'field-error' : 'muted'}>
                      {what}
                    </span>
                  </div>
                  {!review && (
                    <button
                      className="icon-button"
                      type="button"
                      aria-label={[t('clear'), who, what].join(' · ')}
                      onClick={() =>
                        setDraft({
                          bindings: draft.bindings.filter((b) => b !== entry),
                          grants: draft.grants.filter((g) => g !== entry),
                        })
                      }
                    >
                      <Trash2 size={16} aria-hidden />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {stale ? (
          <Problem reason={{ status: 412 }}>{t('stale')}</Problem>
        ) : (
          save.isError && (
            <Problem reason={save.error}>
              {failure(save.error).status === 409 ? t('conflict') : undefined}
            </Problem>
          )
        )}
        <div className="dialog-actions">
          {review ? (
            <button type="button" className="button" disabled={pending} onClick={() => setReview(false)}>
              {base('back')}
            </button>
          ) : (
            <Cancel onClick={close} disabled={pending} />
          )}
          <Submit busy={pending} disabled={!changed || stale}>
            {t(review ? 'publish' : 'review')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export default function PermissionSettings({ project }: { project: ProjectDetail }) {
  const t = useText(policyText)
  const action = useText(actionLabels)
  const { key, api } = useSite()
  const [editing, setEditing] = useState(false)
  const [person, setPerson] = useState('')
  const path = scope(project.id)
  const current = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<PermissionScheme>(path, { signal }),
  })
  const check = '/permissions?project_id=' + project.id + '&user_id=' + person
  const permissions = useQuery({
    queryKey: [...key, check],
    enabled: !!person,
    queryFn: ({ signal }) => api.request<{ permissions: string[] }>(check, { signal }),
  })
  const data = current.data
  const roster = new Map([...(project.direct_members ?? []), ...project.members].map((m) => [m.id, m.name]))
  return (
    <section className="project-section" aria-label={t('heading')}>
      <header>
        <h2>
          {t('heading')}{' '}
          {data && (
            <span className="badge">
              {t('version')} {data.version}
            </span>
          )}
        </h2>
        <button type="button" className="button compact" disabled={!data} onClick={() => setEditing(true)}>
          <ShieldCheck size={16} aria-hidden />
          {t('edit')}
        </button>
      </header>
      {current.isPending && <Loading />}
      {current.isError && <Problem reason={current.error} retry={() => void current.refetch()} />}
      {data && (
        <p className="muted">
          {!data.bindings.length && !data.grants.length
            ? t('default')
            : t('roles') + ' · ' + data.bindings.length + ' / ' + t('grants') + ' · ' + data.grants.length}
        </p>
      )}
      <label className="field policy-check">
        <span>
          <ListChecks size={16} aria-hidden /> {t('view')}
        </span>
        <select className="control" value={person} onChange={(e) => setPerson(e.target.value)}>
          <option value="">{t('select')}</option>
          {[...roster].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {person && permissions.isError && (
        <Problem reason={permissions.error} retry={() => void permissions.refetch()} />
      )}
      {person && permissions.data && (
        <div className="policy-badges" role="status">
          {permissions.data.permissions.map((a) => (
            <span key={a} className="badge">
              {a in actionLabels ? action(a as keyof typeof actionLabels) : a}
            </span>
          ))}
          {!permissions.data.permissions.length && t('noAccess')}
        </div>
      )}
      {editing && data && <Editor current={data} close={() => setEditing(false)} />}
    </section>
  )
}
