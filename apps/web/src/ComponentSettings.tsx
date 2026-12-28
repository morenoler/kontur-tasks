import { useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import type { Component } from '../../../packages/contracts/src/components.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { componentText } from './component-text'
import { useText } from './locale'
import { failure } from './identity'
import { Loading } from './frame'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, usePages } from './work-context'
import './styles/components.css'

type Editor =
  { kind: 'project'; version: number; lead: string | null } | { kind: 'component'; entry?: Component }
function ComponentForm({
  project,
  initial,
  current,
  close,
}: {
  project: ProjectDetail
  initial: Editor
  current?: Component
  close: () => void
}) {
  const t = useText(componentText)
  const invalidate = useInvalidate()
  const root = '/projects/' + project.id
  const team = project.members.filter((member) => member.assignable)
  const entry = initial.kind === 'component' ? initial.entry : undefined
  const [name, setName] = useState(entry?.name ?? '')
  const [lead, setLead] = useState((initial.kind === 'project' ? initial.lead : entry?.lead_id) ?? '')
  const [auto, setAuto] = useState(entry?.auto_assign ?? false)
  const [active, setActive] = useState(entry?.active ?? true)
  const [checked, setChecked] = useState(false)
  const refresh = () => invalidate('/projects', '/issues/', '/audit')
  const save = useCommand(async () => {
    await refresh()
    close()
  })
  const subject = initial.kind === 'project' ? 'configure' : entry ? 'edit' : 'add'
  const stale =
    (initial.kind === 'project'
      ? initial.version !== project.version
      : entry?.version !== current?.version) || failure(save.error).status === 412
  const bad = initial.kind === 'component' && (!name.trim() || [...name.trim()].length > 120)
  const liveLead = initial.kind === 'project' ? project.default_assignee_id : current?.lead_id
  const text = liveLead ? (team.find((x) => x.id === liveLead)?.name ?? t('inactive')) : t('none')
  const duplicate = failure(save.error).code === 'CONFLICT' && initial.kind === 'component'
  function submit() {
    setChecked(true)
    if (save.isPending || bad || (entry && !current)) return
    const options = {
      onError: () => {
        void refresh()
      },
    }
    if (initial.kind === 'project') {
      save.mutate(
        {
          path: root,
          options: { method: 'PATCH', version: project.version, body: { default_assignee_id: lead || null } },
        },
        options,
      )
    } else {
      const candidate = { name: name.trim(), active, auto_assign: auto, lead_id: lead || null }
      const body = entry
        ? Object.fromEntries(
            Object.entries(candidate).filter(
              ([key, value]) => value !== entry[key as keyof typeof candidate],
            ),
          )
        : candidate
      if (!Object.keys(body).length) {
        close()
        return
      }
      save.mutate(
        {
          path: entry ? '/components/' + entry.id : root + '/components',
          options: { method: entry ? 'PATCH' : 'POST', version: current?.version, body },
        },
        options,
      )
    }
  }
  return (
    <Dialog title={t(subject)} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        onKeyDownCapture={stale ? requireConfirmation : undefined}
      >
        {stale && !save.isPending && (
          <div className="note" role="alert">
            {t('stale')}
            <br />
            {current && (
              <>
                {current.name} · {t(current.active ? 'active' : 'off')}{' '}
                {current.auto_assign ? ' · ' + t('automatic') : ''} ·{' '}
              </>
            )}
            {text}
          </div>
        )}
        {initial.kind === 'component' && (
          <label className="field">
            {t('name')}
            <input
              data-focus
              className="control"
              value={name}
              required
              aria-invalid={checked && bad}
              onChange={(e) => {
                setName(e.target.value)
                if (duplicate) save.reset()
              }}
            />
          </label>
        )}
        {checked && bad && (
          <div role="alert" className="note error">
            {t('invalid')}
          </div>
        )}
        <label className="field">
          {t(initial.kind === 'project' ? 'projectDefault' : 'lead')}
          <select className="control" value={lead} onChange={(e) => setLead(e.target.value)}>
            <option value="">{t('none')}</option>
            {lead && !team.some((m) => m.id === lead) && (
              <option value={lead} disabled>
                {t('inactive')}
              </option>
            )}
            {team.map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
              </option>
            ))}
          </select>
        </label>
        {initial.kind === 'component' && (
          <>
            <label className="component-option">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              {t('auto')}
            </label>
            <label className="component-option">
              <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
              {t('active')}
            </label>
          </>
        )}
        {duplicate ? (
          <div className="note error" role="alert">
            {t('conflict')}
          </div>
        ) : (
          save.isError && !stale && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!!entry && !current}>
            {t(stale ? 'retry' : 'save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
export default function ComponentSettings({ project }: { project: ProjectDetail }) {
  const t = useText(componentText)
  const list = usePages<Component>('/projects/' + project.id + '/components')
  const [editor, setEditor] = useState<Editor>()
  const label = (id?: string | null) =>
    id ? (project.members.find((m) => m.id === id)?.name ?? t('inactive')) : t('none')
  return (
    <section className="project-section" aria-label={t('title')}>
      <header>
        <h2>{t('title')}</h2>
        <button type="button" className="button compact" onClick={() => setEditor({ kind: 'component' })}>
          <Plus size={15} aria-hidden />
          {t('add')}
        </button>
      </header>
      <p className="muted small">{t('help')}</p>
      <div className="component-default">
        <div>
          <span className="small muted">{t('projectDefault')}</span>
          <br />
          <strong>{label(project.default_assignee_id)}</strong>
        </div>
        <button
          type="button"
          className="text-action"
          onClick={() =>
            setEditor({
              kind: 'project',
              version: project.version,
              lead: project.default_assignee_id ?? null,
            })
          }
        >
          {t('configure')}
        </button>
      </div>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : (
        <>
          {!list.items.length && <p className="small muted">{t('empty')}</p>}
          <ul className="component-list">
            {list.items.map((row) => (
              <li key={row.id}>
                <strong>{row.name}</strong>
                <span className="small muted">{label(row.lead_id)}</span>
                {!row.active ? (
                  <span className="badge">{t('off')}</span>
                ) : row.auto_assign && row.lead_id ? (
                  <span className="badge">{t('automatic')}</span>
                ) : null}
                <button
                  type="button"
                  aria-label={t('edit')}
                  title={t('edit')}
                  className="icon-button"
                  onClick={() => setEditor({ kind: 'component', entry: row })}
                >
                  <Pencil size={16} />
                </button>
              </li>
            ))}
          </ul>
          <More list={list} />
        </>
      )}
      {editor && (
        <ComponentForm
          project={project}
          initial={editor}
          current={
            editor.kind === 'component' ? list.items.find((c) => c.id === editor.entry?.id) : undefined
          }
          close={() => setEditor(undefined)}
        />
      )}
    </section>
  )
}
