import { Layers, Pencil, Plus, ShieldCheck, UsersRound } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { AccessSubject, Group, SecurityLevel } from '../../../packages/contracts/src/access.js'
import type { Member, Person, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { accessText } from './access-text'
import { Loading } from './frame'
import { failure } from './identity'
import { common, useText, useTitle } from './locale'
import { canManageTeam } from './organization'
import { projectText } from './project-text'
import FieldSettings from './FieldSettings'
import OrganizationPermissions from './OrganizationPermissions'
import { Blank, Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, usePages, useRefreshAccess, useSite } from './work-context'
import './styles/access.css'

const identity = (s: AccessSubject) =>
  'role' in s ? 'r.' + s.role : 'group_id' in s ? 'g.' + s.group_id : 'u.' + s.user_id
const subjectFor = (s: string): AccessSubject =>
  s.startsWith('u.')
    ? { user_id: s.slice(2) }
    : s.startsWith('g.')
      ? { group_id: s.slice(2) }
      : { role: s.slice(2) as (typeof roles)[number] }
const roles = ['project_admin', 'member', 'viewer', 'guest'] as const
const sortByName = (a: Person, b: Person) => a.name.localeCompare(b.name)
type Entry = Group | SecurityLevel
type EditorProps = { project?: ProjectDetail; record?: Entry; close: () => void }

function AccessEditor({ project, record, close }: EditorProps) {
  const t = useText(accessText)
  const label = useText(projectText)
  const base = useText(common)
  const { notify } = useSite()
  const refresh = useRefreshAccess()
  const initial = record
    ? 'members' in record
      ? record.members.map(identity)
      : record.user_ids.map((id) => 'u.' + id)
    : []
  const [selected, setSelected] = useState(() => new Set(initial))
  const [name, setName] = useState(record?.name ?? '')
  const [active, setActive] = useState(record?.active ?? true)
  const people = usePages<Member>('/members?limit=100', !project)
  const groups = usePages<Person>('/projects/' + project?.id + '/access-groups?limit=100', !!project)
  const save = useCommand(async () => {
    await refresh(true)
    close()
    notify(t(project ? 'levelSaved' : 'groupSaved'))
  })
  const list = project ? groups : people
  const persons =
    project?.members ??
    people.items
      .filter((p) => p.state === 'ACTIVE' && p.role !== 'guest' && p.role !== 'customer')
      .map((p) => ({ id: p.user_id, name: p.name }))
  const known = new Set([
    ...groups.items.map((g) => 'g.' + g.id),
    ...persons.map((p) => 'u.' + p.id),
    ...roles.map((r) => 'r.' + r),
  ])
  const missing = initial.filter((id) => !known.has(id))
  const changed = !record || record.active !== active || record.name !== name.trim()
  const changedSelection =
    !record || initial.length !== selected.size || initial.some((id) => !selected.has(id))
  const valid = !!name.trim() && (!project || !!selected.size) && (changed || changedSelection)
  function choice(id: string, text: string) {
    return (
      <label key={id} className="access-choice">
        <input
          type="checkbox"
          checked={selected.has(id)}
          onChange={(e) => {
            const next = new Set(selected)
            if (e.target.checked) next.add(id)
            else next.delete(id)
            setSelected(next)
          }}
        />
        <span>{text}</span>
      </label>
    )
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid || save.isPending) return
    const scope = project ? '/projects/' + project.id + '/security-levels' : '/groups'
    const path = record ? (project ? '/security-levels/' : '/groups/') + record.id : scope
    const assignments = project
      ? { members: [...selected].map(subjectFor) }
      : { user_ids: [...selected].map((s) => s.slice(2)) }
    save.mutate({
      path,
      options: {
        method: record ? 'PATCH' : 'POST',
        version: record?.version,
        body: { name: name.trim(), ...(record && { active }), ...(changedSelection && assignments) },
      },
    })
  }
  return (
    <Dialog
      title={t(project ? (record ? 'editLevel' : 'createLevel') : record ? 'editGroup' : 'createGroup')}
      busy={save.isPending}
      onClose={close}
    >
      <form className="dialog-form" onSubmit={submit}>
        <label className="field">
          {t(project ? 'levelName' : 'groupName')}
          <input
            data-focus
            required
            maxLength={120}
            className="control"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {record && (
          <label className="access-choice">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {t(project ? 'enabled' : 'active')}
          </label>
        )}
        {project ? (
          <p className="muted">{t('levelHelp')}</p>
        ) : (
          record && <p className="muted">{t('groupHint')}</p>
        )}
        {project && (
          <>
            <fieldset className="access-list">
              <legend>{t('roles')}</legend>
              {roles.map((role) => choice('r.' + role, label(role)))}
            </fieldset>
            {groups.items.length > 0 && (
              <fieldset className="access-list">
                <legend>{t('groups')}</legend>
                {[...groups.items].sort(sortByName).map((g) => choice('g.' + g.id, g.name))}
              </fieldset>
            )}
          </>
        )}
        <fieldset className="access-list">
          <legend>{t(project ? 'projectUsers' : 'people')}</legend>
          {[...persons].sort(sortByName).map((p) => choice('u.' + p.id, p.name))}
        </fieldset>
        {list.isPending && <Loading />}
        {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
        <More list={list} />
        {list.isSuccess && !list.hasNextPage && missing.length > 0 && (
          <fieldset className="access-list">
            <legend>{t('unavailable')}</legend>
            {missing.map((id) => choice(id, id.slice(2)))}
          </fieldset>
        )}
        {project && !selected.size && <span className="field-hint">{t('levelHint')}</span>}
        {save.isError && (
          <Problem reason={save.error}>
            {failure(save.error).status === 409 ? t(project ? 'nameConflict' : 'duplicate') : undefined}
          </Problem>
        )}
        <div className="dialog-actions">
          <span className="access-total">
            {t('selected')} · {selected.size}
          </span>
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!valid || list.isPending || list.isError}>
            {base(record ? 'save' : 'create')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function Directory({ project }: { project?: ProjectDetail }) {
  const t = useText(accessText)
  const base = useText(common)
  const [current, setCurrent] = useState<Entry | 'create' | null>(null)
  const list = usePages<Entry>(project ? '/projects/' + project.id + '/security-levels' : '/groups')
  const Heading = project ? 'h2' : 'h1'
  const Icon = project ? ShieldCheck : UsersRound
  return (
    <section className={project ? 'project-section' : 'page access-page'}>
      <header className={project ? undefined : 'page-head'}>
        <Heading>{t(project ? 'levels' : 'groups')}</Heading>
        <button
          className={'button ' + (project ? 'compact' : 'primary')}
          type="button"
          onClick={() => setCurrent('create')}
        >
          <Plus size={16} aria-hidden />
          {t(project ? 'createLevel' : 'createGroup')}
        </button>
      </header>
      {!project && <p className="muted">{t('groupHelp')}</p>}
      {list.isPending && <Loading />}
      {list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
      {list.isSuccess &&
        !list.items.length &&
        (project ? <p className="muted">{t('noLevels')}</p> : <Blank icon={Layers} title={t('noGroups')} />)}
      {[...list.items].sort(sortByName).map((entry) => (
        <div key={entry.id} className="access-row">
          <Icon size={18} aria-hidden />
          <strong>{entry.name}</strong>
          <span className="badge">
            {entry.active
              ? 'user_ids' in entry
                ? entry.user_ids.length
                : entry.members.length
              : t('inactive')}
          </span>
          <button
            type="button"
            className="icon-button"
            aria-label={base('edit') + ' · ' + entry.name}
            title={base('edit')}
            onClick={() => setCurrent(entry)}
          >
            <Pencil size={16} aria-hidden />
          </button>
        </div>
      ))}
      <More list={list} />
      {!project&&<><OrganizationPermissions/><FieldSettings/></>}
      {current && (
        <AccessEditor
          project={project}
          record={current === 'create' ? undefined : current}
          close={() => setCurrent(null)}
        />
      )}
    </section>
  )
}

export function LevelSettings({ project }: { project: ProjectDetail }) {
  return <Directory project={project} />
}

export function Groups() {
  const { tenant } = useSite()
  const t = useText(accessText)
  useTitle(t('groups'))
  return canManageTeam(tenant.role) ? <Directory /> : <Problem reason={{ status: 403 }} />
}
