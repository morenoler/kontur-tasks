import { ArrowRight, CircleAlert, Pencil, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react'
import { lazy, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Member, ProjectDetail, ProjectRole, ProjectUser } from '../../../packages/contracts/src/types.js'
import { SettingsIndex } from './SettingsIndex'
import { Loading } from './frame'
import { common, useText } from './locale'
import { errorKey } from './organization'
import { useFeature } from './features'
import { projectText } from './project-text'
import { ArchiveAction } from './ProjectArchive'
import { ProjectNotifications } from './ProjectNotifications'
import { ProjectTabs } from './NavigationSettings'
import {
  asProjectMember, latestWithDraft, memberDifferences, memberRoles, membershipBody, validProjectName,
  type RoleDifference,
} from './projects'
import type { MembershipPreview } from './read-models'
import { teamText } from './team-text'
import { Avatar, Blank, Cancel, Dialog, More, Problem, SearchBox, Submit, requireConfirmation } from './ui'
import { useCommand, useDebounced, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'

function RenameProject({ project, close }: { project: ProjectDetail; close: () => void }) {
  const t = useText(projectText)
  const base = useText(common)
  const team = useText(teamText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const [name, setName] = useState(project.name)
  const [initial] = useState(project)
  const [checked, setChecked] = useState(false)
  const save = useCommand(async () => {
    await invalidate('/projects', '/home', '/audit')
    close()
    notify(t('projectSaved'))
  })
  const stale = project.version !== initial.version || errorKey(save.error) === 'stale'
  const valid = validProjectName(name)
  const reload = () => { void invalidate('/projects/' + project.id, '/projects/by-key/' + project.key) }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setChecked(true)
    if (!valid || save.isPending) return
    save.mutate({ path: '/projects/' + project.id, options: {
      method: 'PATCH', body: { name: name.trim() }, version: project.version,
    } }, { onError: (reason) => { if (errorKey(reason) === 'stale') reload() } })
  }

  return <Dialog title={t('editProject')} onClose={close} busy={save.isPending}>
    <form className="dialog-form" onSubmit={submit} noValidate
      onKeyDownCapture={stale ? requireConfirmation : undefined}>
      {stale && <>
        <Problem reason={{ status: 412 }} retry={project.version === initial.version ? reload : undefined} />
        <p className="small">{team('staleCurrent')} · <strong>{project.name}</strong></p>
      </>}
      <label className="field">{t('projectName')}
        <input data-focus className="control" required autoComplete="off" value={name}
          aria-invalid={checked && !valid} onChange={(event) => setName(event.target.value)} />
        {checked && !valid && <span className="field-error" role="alert">{t('nameInvalid')}</span>}
      </label>
      {save.isError && errorKey(save.error) !== 'stale' && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={name.trim() === project.name || (stale && initial.version === project.version)}>
          {stale ? team('reapply') : base('save')}
        </Submit>
      </div>
    </form>
  </Dialog>
}

function PeoplePicker({ selected, add }: { selected: ProjectUser[]; add: (person: ProjectUser) => void }) {
  const t = useText(projectText)
  const [query, setQuery] = useState('')
  const search = useDebounced(query.trim())
  const waiting = search !== query.trim()
  const people = usePages<Member>('/members' + (search ? '?q=' + encodeURIComponent(search) : ''))
  const existing = new Set(selected.map(({ id }) => id))
  const available = people.items.filter((member) => member.state === 'ACTIVE' &&
    memberRoles(member).length > 0 && !existing.has(member.user_id))
  return <div className="picker-section">
    <SearchBox value={query} onChange={setQuery} label={t('peopleSearch')} clear={t('clearSearch')} />
    {(waiting || people.isPending) && <Loading />}
    {!waiting && people.isError && <Problem reason={people.error} retry={() => void people.refetch()} />}
    {!waiting && people.isSuccess && <div className="picker-list">
      {available.map((person) => <button type="button" className="picker-row" key={person.id}
        onClick={() => add(asProjectMember(person))}>
        <Avatar name={person.name} id={person.user_id} size="small" />
        <span className="person-copy"><span>{person.name}</span><span className="person-extra">{person.email}</span></span>
        <UserPlus size={16} aria-label={t('addPerson')} />
      </button>)}
      {!available.length && !people.hasNextPage && <p className="small muted">{t('emptyAvailable')}</p>}
      <More list={people} />
    </div>}
  </div>
}

function Differences({ changes }: { changes: RoleDifference[] }) {
  const t = useText(projectText)
  return <div className="role-diffs">{changes.map((person) => (
    <div key={person.id} className="role-diff">
      <strong>{person.name}</strong>
      <span>{t(person.from ?? 'none')}</span>
      <ArrowRight size={14} aria-hidden />
      <span>{t(person.to ?? 'none')}</span>
    </div>
  ))}</div>
}

function AccessEditor({ project, close }: { project: ProjectDetail; close: () => void }) {
  const service = useFeature('SERVICE')
  const t = useText(projectText)
  const base = useText(common)
  const navigate = useNavigate()
  const { path, session, notify } = useSite()
  const invalidate = useInvalidate()
  const refreshAccess = useRefreshAccess()
  const [initial, setInitial] = useState(project)
  const original=initial.direct_members??initial.members
  const direct=project.direct_members??project.members
  const [draft, setDraft] = useState(direct)
  const [review, setReview] = useState<MembershipPreview | null>(null)
  const preview = useCommand<MembershipPreview>(setReview)
  const save = useCommand<ProjectDetail | { access_lost: true }>(async (result) => {
    const mineRemoved = 'access_lost' in result && result.access_lost
    close()
    notify(t('membershipSaved'))
    if (mineRemoved) navigate(path('/home'), { replace: true })
    const previousRole = original.find(({ id }) => id === session.user.id)?.role
    const nextRole = draft.find(({ id }) => id === session.user.id)?.role
    await refreshAccess(mineRemoved || previousRole !== nextRole)
  })
  const busy = save.isPending || preview.isPending
  const reason = save.error ?? preview.error
  const stale = initial.version !== project.version || errorKey(reason) === 'stale'
  const changes = memberDifferences(original, draft)
  const reload = () => { void invalidate('/projects/' + project.id, '/projects/by-key/' + project.key) }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (stale) {
      if (project.version === initial.version) { reload(); return }
      setDraft(latestWithDraft(original, draft, direct))
      setInitial(project)
      setReview(null)
      preview.reset()
      save.reset()
      return
    }
    const command = {
      path: '/projects/' + project.id + '/members',
      options: { method: 'PUT' as const, body: membershipBody(draft, !review), version: initial.version },
    }
    const onError = (reason: unknown) => { if (errorKey(reason) === 'stale') reload() }
    if (review) save.mutate(command, { onError })
    else preview.mutate(command, { onError })
  }
  return <Dialog size="wide" title={t('manageTeam')} busy={busy} onClose={close}>
    <form className="dialog-form" onSubmit={submit}>
      <strong>{project.name} · {project.key}</strong>
      {stale ? <>
        <Problem reason={{ status: 412 }}>{t('membershipUpdated')}</Problem>
        <h3>{t('conflicts')}</h3>
        <Differences changes={memberDifferences(original, direct)} />
        <h3>{t('review')} · {changes.length}</h3>
        <Differences changes={changes} />
      </> : review ? <>
        <h3>{t('review')} · {changes.length}</h3>
        <Differences changes={changes} />
        {review.removed.length > 0 && <div className="note warning">
          <CircleAlert size={18} aria-hidden />
          <div>
            <p>{t('removedHint')}</p>
            <strong>{review.removed.map((user) => user.name).join(', ')}</strong>
          </div>
        </div>}
      </> : <>
        <h3>{t('addPerson')}</h3>
        <PeoplePicker selected={draft} add={(person) => setDraft([person, ...draft])} />
        <h3>{t('projectMembers')} · {draft.length}</h3>
        <div className="project-access-rows">
          {draft.map((member) => <div className="access-row" key={member.id}>
            <div className="person">
              <Avatar name={member.name} id={member.id} size="small" />
              <span className="truncate">{member.name}</span>
            </div>
            <select className="control" value={member.role} aria-label={t('projectRole') + ' · ' + member.name}
              onChange={(event) => {
                const role = event.target.value as ProjectRole
                setDraft(draft.map((item) => item.id === member.id ? { ...item, role } : item))
              }}>
              {memberRoles(member, project.kind === 'SERVICE' && (service || member.role === 'agent')).map((role) => <option value={role} key={role}>{t(role)}</option>)}
            </select>
            <button type="button" className="icon-button" title={t('removePerson')}
              aria-label={t('removePerson') + ' · ' + member.name}
              onClick={() => setDraft(draft.filter((person) => person.id !== member.id))}>
              <Trash2 size={16} aria-hidden />
            </button>
          </div>)}
          {!draft.length && <p className="muted small">{t('emptyTeam')}</p>}
        </div>
      </>}
      {reason && !stale && <Problem reason={reason} />}
      <div className="dialog-actions">
        {review && !stale
          ? <button type="button" className="button plain" disabled={busy}
              onClick={() => { setReview(null); save.reset() }}>{base('back')}</button>
          : <Cancel onClick={close} disabled={busy} />}
        <Submit disabled={!stale && !changes.length} busy={busy} danger={!stale && !!review?.removed.length}>
          {stale ? t(initial.version === project.version ? 'retry' : 'applyDraft') : t(review ? 'grant' : 'preview')}
        </Submit>
      </div>
    </form>
  </Dialog>
}

export function ProjectTeam({ project, editable = false }: { project: ProjectDetail; editable?: boolean }) {
  const [editing, setEditing] = useState(false)
  const t = useText(projectText)
  return <section className="project-section">
    <header>
      <h2>{t('projectMembers')} <span className="badge">{project.members.length}</span></h2>
      {editable && <button type="button" className="button compact" onClick={() => setEditing(true)}>
        <ShieldCheck size={16} aria-hidden />{t('manageTeam')}
      </button>}
    </header>
    {!project.members.length && <Blank title={t('emptyTeam')} icon={Users} />}
    {project.members.map((person) => (
      <div className="project-team-row" key={person.id}>
        <div className="person"><Avatar name={person.name} id={person.id} />
          <span className="truncate">{person.name}</span></div>
        <span>{t(person.role)}</span>
      </div>
    ))}
    {editing && <AccessEditor project={project} close={() => setEditing(false)} />}
  </section>
}

const FormSettings = lazy(() => import('./FormSettings'))
const ComponentSettings = lazy(() => import('./ComponentSettings'))
const WorkflowEditor = lazy(() => import('./WorkflowEditor'))
const FieldSettings = lazy(() => import('./FieldSettings'))
const LevelSettings = lazy(() => import('./AccessSettings').then(({ LevelSettings }) => ({ default: LevelSettings })))
const PermissionSettings = lazy(() => import('./PermissionSettings'))

export function ProjectSettings({ project }: { project: ProjectDetail }) {
  const [editing, setEditing] = useState(false)
  const t = useText(projectText)
  const forms = useFeature('FORMS')
  return <>
    <SettingsIndex sections={{
      general: (
        <section className="project-section">
          <header>
            <h2>{t('projectDetails')}</h2>
            <button className="button compact" type="button" onClick={() => setEditing(true)}>
              <Pencil size={15} aria-hidden />{t('editProject')}
            </button>
          </header>
          <dl className="profile-data">
            <dt>{t('projectName')}</dt><dd>{project.name}</dd>
            <dt>{t('projectKey')}</dt><dd>{project.key}</dd>
            <dt>{t('kind')}</dt><dd>{t(project.kind)}</dd>
            <dt>{t('template')}</dt><dd>{t(project.template)} · {project.template_revision}</dd>
          </dl>
        </section>
      ),
      people: <ProjectTeam project={project} editable />,
      tabs: <ProjectTabs project={project} />,
      notifications: <ProjectNotifications project={project} />,
      components: <ComponentSettings project={project} />,
      forms: forms ? <FormSettings project={project} /> : null,
      permissions: <PermissionSettings project={project} />,
      levels: <LevelSettings project={project} />,
      fields: <FieldSettings project={project} />,
      process: <WorkflowEditor project={project} />,
      archive: (
        <section className="project-section">
          <header><h2>{t('archivedProjects')}</h2><ArchiveAction project={project} /></header>
          <p className="small muted">{t('archiveHint')}</p>
        </section>
      ),
    }} />
    {editing && <RenameProject project={project} close={() => setEditing(false)} />}
  </>
}
