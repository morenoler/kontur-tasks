import { CircleAlert, Search, Settings2, UserPlus, Users } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { Invitation, Member, TenantRole } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { common, useText, useTitle } from './locale'
import { assignableRoles, canChangeMember, canManageTeam, canReadTeam, changedMember, errorKey } from './organization'
import { useIdentity } from './session'
import { useProjects } from './project-context'
import { projectText } from './project-text'
import { hasProjectPermission } from './projects'
import { teamText } from './team-text'
import { Avatar, Blank, Cancel, Dialog, More, Problem, SearchBox, Submit } from './ui'
import { useCommand, useDebounced, useInvalidate, usePages, useSite } from './work-context'
import './styles/members.css'

function MemberIdentity({ person }: { person: Member }) {
  const { session } = useSite()
  const t = useText(teamText)
  return <div className="person">
    <Avatar name={person.name} id={person.user_id} />
    <div className="person-copy">
      <span className="person-name">
        <span>{person.name}</span>
        {person.user_id === session.user.id && <span className="badge blue">{t('you')}</span>}
      </span>
      <span className="person-extra">{person.email}</span>
    </div>
  </div>
}

function RoleField({ value, onChange }: { value: TenantRole; onChange: (value: TenantRole) => void }) {
  const { tenant } = useSite()
  const t = useText(teamText)
  return <label className="field">{t('role')}
    <select className="control" value={value} onChange={(event) => onChange(event.target.value as TenantRole)}>
      {assignableRoles(tenant.role).map((role) => <option key={role} value={role}>{t(role)}</option>)}
    </select>
  </label>
}

export function InviteDialog({ close }: { close: () => void }) {
  const { tenant, notify } = useSite()
  const t = useText(teamText)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<TenantRole>('member')
  const [invalid, setInvalid] = useState(false)
  const p = useText(projectText)
  const catalog = useProjects()
  const available = catalog.items.filter((item) => hasProjectPermission(item, 'project.configure'))
  const [chosen, setChosen] = useState('')
  const guest = role === 'guest'
  const projectId = available.find(({ id }) => id === chosen)?.id ?? available[0]?.id
  const invite = useCommand<Invitation>(() => {
    close()
    notify(t('sent'))
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invite.isPending || (guest && !projectId)) return
    const input = event.currentTarget.elements.namedItem('email') as HTMLInputElement
    if (!input.validity.valid || !email.trim()) {
      setInvalid(true)
      input.focus()
      return
    }
    invite.mutate({ path: '/invitations', options: {
      method: 'POST', body: { email: email.trim(), roles: [role], ...(guest ? { project_id: projectId } : {}) },
    } })
  }
  return <Dialog title={t('inviteTitle')} onClose={close} busy={invite.isPending}>
    <form className="dialog-form" onSubmit={submit} noValidate>
      <div className="person bordered">
        <Avatar name={tenant.name} id={tenant.id} />
        <div className="person-copy"><span className="person-name">{tenant.name}</span></div>
      </div>
      <label className="field">{t('email')}
        <input data-focus className="control" type="email" name="email" placeholder="name@company.ru"
          required value={email} onChange={(event) => { setEmail(event.target.value); setInvalid(false) }}
          autoComplete="off" spellCheck={false} aria-invalid={invalid} aria-describedby={invalid ? 'email-error' : undefined} />
        {invalid && <span className="field-error" id="email-error" role="alert">{t('emailInvalid')}</span>}
      </label>
      <RoleField value={role} onChange={setRole} />
      {guest && <div>
        {catalog.isPending && <Loading />}
        {catalog.isError && <Problem reason={catalog.error} retry={() => void catalog.refetch()} />}
        {catalog.isSuccess && (!available.length ? <p className="note warning">{p('empty')}</p> :
          <label className="field">{p('project')}
            <select className="control" required value={projectId} onChange={(event) => setChosen(event.target.value)}>
              {available.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.key}</option>)}
            </select>
          </label>)}
        <More list={catalog} />
      </div>}
      <p className="small muted">{t('inviteHint')}</p>
      {invite.isError && <Problem reason={invite.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={invite.isPending} />
        <Submit busy={invite.isPending} disabled={guest && !projectId} icon={UserPlus}>{t('sendInvite')}</Submit>
      </div>
    </form>
  </Dialog>
}

function AccessDialog({ initial, current, close }: { initial: Member; current?: Member; close: () => void }) {
  const t = useText(teamText)
  const base = useText(common)
  const { tenant, session, notify } = useSite()
  const { refresh } = useIdentity()
  const invalidate = useInvalidate()
  const [role, setRole] = useState(initial.role)
  const [state, setState] = useState(initial.state)
  const mine = initial.user_id === session.user.id
  const save = useCommand<Member>(async () => {
    if (mine) await refresh(true)
    await invalidate('/members')
    close()
    notify(t('memberSaved'))
  })
  const stale = errorKey(save.error) === 'stale' || (current && current.version !== initial.version)
  const latest = current ?? initial
  const changes = changedMember(latest, { role, state })
  const revoke = changes.state === 'DISABLED'
  const hasChanges = !!(changes.role || changes.state)
  const unavailable = !current || !canChangeMember(tenant.role, current.role)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!hasChanges || !current || unavailable || save.isPending) return
    save.mutate({
      path: '/members/' + current.id,
      options: { method: 'PATCH', version: current.version, body: changes },
    }, {
      onError: (reason) => { if (errorKey(reason) === 'stale') void invalidate('/members') },
    })
  }
  return <Dialog title={t('memberEdit')} onClose={close} busy={save.isPending}>
    <form className="dialog-form" onSubmit={submit}>
      <MemberIdentity person={latest} />
      {unavailable && <Problem reason={{ status: 403 }} />}
      {stale && !unavailable && <>
        <Problem reason={{ status: 412 }} />
        <div className="bordered small">
          <div className="muted">{t('staleCurrent')}</div>
          <strong>{t(latest.role)} · {t(latest.state === 'ACTIVE' ? 'active' : 'disabled')}</strong>
        </div>
        <h3>{t('draft')}</h3>
      </>}
      <RoleField value={role} onChange={setRole} />
      <label className="field">{t('enabled')}
        <select className="control" value={state} onChange={(event) => setState(event.target.value as Member['state'])}>
          <option value="ACTIVE">{t('active')}</option>
          <option value="DISABLED">{t('disabled')}</option>
        </select>
      </label>
      {(revoke || changes.role) && <div className="note warning">
        <CircleAlert aria-hidden size={16} />
        <span>{t(revoke ? 'removeWarning' : 'roleWarning')} {mine && t('selfWarning')}</span>
      </div>}
      {save.isError && errorKey(save.error) !== 'stale' && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={unavailable || !hasChanges || (!!stale && initial.version === latest.version)}
          danger={revoke}>{revoke ? t('revoke') : stale ? t('reapply') : base('save')}</Submit>
      </div>
    </form>
  </Dialog>
}

export function Members() {
  const t = useText(teamText)
  const { tenant } = useSite()
  const [inviting, setInviting] = useState(false)
  const [editing, setEditing] = useState<Member | null>(null)
  const [query, setQuery] = useState('')
  const search = useDebounced(query.trim())
  const canEdit = canManageTeam(tenant.role)
  const allowed = canReadTeam(tenant.role)
  const members = usePages<Member>('/members' + (search ? '?q=' + encodeURIComponent(search) : ''), allowed)
  useTitle(t('people'))
  if (!allowed) return <Problem reason={{ status: 403 }} />

  const invite = canEdit && <button className="button primary" type="button" onClick={() => setInviting(true)}>
    <UserPlus size={17} aria-hidden />{t('invite')}
  </button>
  return <section className="page members-page">
    <header className="page-head"><h1>{t('people')}</h1>{invite}</header>
    <div className="page-toolbar">
      <SearchBox value={query} onChange={setQuery} label={t('peopleSearch')} clear={t('clearSearch')} />
    </div>
    {members.isPending && <Loading />}
    {members.isError && <Problem reason={members.error} retry={() => void members.refetch()} />}
    {members.isSuccess && (!members.items.length
      ? search ? <Blank title={t('matches')} icon={Search} hint={t('matchesHint')}>
          <button className="button" type="button" onClick={() => setQuery('')}>{t('clearSearch')}</button>
        </Blank> : <Blank title={t('empty')} icon={Users}>{invite}</Blank>
      : <>
        <table className="member-table" aria-label={t('people')}>
          <thead><tr>
            <th scope="col">{t('user')}</th>
            <th scope="col">{t('role')}</th>
            <th scope="col">{t('state')}</th>
            {canEdit && <th scope="col"><span className="sr-only">{t('memberEdit')}</span></th>}
          </tr></thead>
          <tbody>{members.items.map((person) => <tr key={person.id}>
            <td><MemberIdentity person={person} /></td>
            <td>{t(person.role)}</td>
            <td>
              <span className={'badge dot ' + (person.state === 'ACTIVE' ? 'positive' : '')}>
                {t(person.state === 'ACTIVE' ? 'active' : 'disabled')}
              </span>
            </td>
            {canEdit && <td>
              {canChangeMember(tenant.role, person.role) && <button type="button" className="icon-button"
                onClick={() => setEditing(person)} title={t('memberEdit')} aria-label={t('memberEdit') + ' · ' + person.name}>
                <Settings2 size={17} aria-hidden />
              </button>}
            </td>}
          </tr>)}</tbody>
        </table>
        <More list={members} />
      </>)}
    {inviting && canEdit && <InviteDialog close={() => setInviting(false)} />}
    {editing && canEdit && <AccessDialog initial={editing} close={() => setEditing(null)}
      current={members.items.find(({ id }) => id === editing.id)} />}
  </section>
}
