import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { Link2, Plus, Unlink } from 'lucide-react'
import type { Project } from '../../../packages/contracts/src/types.js'
import type { Idea, IdeaDelivery as Delivery, IdeaProgress } from '../../../packages/contracts/src/ideas.js'
import { useText, useLocale } from './locale'
import { InputField, SelectField, useServiceQuery } from './service-common'
import { usePages, useSite, useCommand } from './work-context'
import { useProject } from './project-context'
import { Loading } from './frame'
import { More, Problem, Submit } from './ui'
import { failure } from './identity'
import { discoveryText } from './discovery-text'
import { Decimal, ProgressOptions, SaveProblem, useDiscoveryRefresh } from './DiscoveryControls'
import { ideaPath, levelName } from './discovery-model'

function AddWork({ item, done }: { item: Idea; done: () => Promise<void> }) {
  const t = useText(discoveryText)
  const { api } = useSite()
  const [newIssue, create] = useState(false)
  const [key, enterKey] = useState('')
  const [summary, describe] = useState('')
  const [points, estimate] = useState('')
  const [projectId, selectProject] = useState('')
  const [typeId, selectType] = useState('')
  const [checking, check] = useState(false)
  const [error, showError] = useState<unknown>()
  const projects = usePages<Project>('/projects?limit=100', newIssue)
  const eligible = projects.items.filter((p) => !p.archived_at && p.permissions.includes('issue.create'))
  const project = useProject(projectId || undefined)
  const createType = project.data?.types.find((type) => type.id === typeId)
  const save = useCommand(async () => {
    enterKey('')
    describe('')
    estimate('')
    await done()
  })
  const busy = checking || save.isPending
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    showError(undefined)
    if (newIssue && (!createType || !summary.trim())) return
    try {
      check(true)
      const body = newIssue
        ? {
            new_issue: {
              project_id: projectId,
              type_id: typeId,
              summary: summary.trim(),
              points: points ? Number(points) : null,
            },
          }
        : {
            issue_id: (
              await api.request<{ id: string }>(
                '/issues/by-key/' + encodeURIComponent(key.trim().toUpperCase()),
              )
            ).id,
          }
      save.mutate({
        path: ideaPath(item.id) + '/deliveries',
        options: { method: 'POST', version: item.version, body },
      })
    } catch (reason) {
      showError(reason)
    } finally {
      check(false)
    }
  }
  return (
    <form className="svc-group svc-form" onSubmit={submit}>
      <div className="svc-actions">
        <button
          type="button"
          className="button compact"
          aria-pressed={!newIssue}
          onClick={() => {
            create(false)
            showError(undefined)
            save.reset()
          }}
          disabled={busy}
        >
          <Link2 size={15} aria-hidden />
          {t('existing')}
        </button>
        <button
          type="button"
          className="button compact"
          aria-pressed={newIssue}
          onClick={() => {
            create(true)
            showError(undefined)
            save.reset()
          }}
          disabled={busy}
        >
          <Plus size={15} aria-hidden />
          {t('createIssue')}
        </button>
      </div>
      {newIssue ? (
        <div className="svc-stack">
          <SelectField
            label={t('issueProject')}
            value={projectId}
            onChange={(id) => {
              selectProject(id)
              selectType('')
            }}
            required
          >
            <option value="">{t('choose')}</option>
            {eligible.map((p) => (
              <option key={p.id} value={p.id}>
                {p.key} · {p.name}
              </option>
            ))}
          </SelectField>
          <More list={projects} />
          {projects.isError && <Problem reason={projects.error} />}
          {project.isError && <Problem reason={project.error} />}
          <SelectField
            label={t('issueType')}
            value={typeId}
            onChange={selectType}
            required
            disabled={!project.data}
          >
            <option value="">{t('choose')}</option>
            {project.data?.types
              .filter((type) => type.level >= 0)
              .map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
          </SelectField>
          <InputField
            label={t('issueSummary')}
            value={summary}
            onChange={describe}
            maxLength={255}
            required
          />
          <Decimal label={t('points')} min={0} step={0.01} value={points} onChange={estimate} />
        </div>
      ) : (
        <InputField label={t('issueKey')} value={key} onChange={enterKey} placeholder="SHOP-42" required />
      )}
      <p className="small muted">{t('linkHint')}</p>
      {!!error && <Problem reason={error} />}
      {save.isError && <SaveProblem error={save.error} />}
      <Submit busy={busy} disabled={newIssue ? !createType || !summary.trim() : !key.trim()}>
        {t(newIssue ? 'createAndLink' : 'connect')}
      </Submit>
    </form>
  )
}

export default function IdeaDelivery({ item, canEdit }: { item: Idea; canEdit: boolean }) {
  const t = useText(discoveryText)
  const { locale } = useLocale()
  const { path } = useSite()
  const [mode, setMode] = useState(item.mode)
  const [level, setLevel] = useState(String(item.level))
  const root = ideaPath(item.id)
  const progress = useServiceQuery<IdeaProgress>(
    root + '/progress?mode=' + mode + '&level=' + level,
    true,
    30000,
  )
  const list = usePages<Delivery>(root + '/deliveries', true, () => 30000)
  const done = useDiscoveryRefresh()
  const remove = useCommand(done)
  const percent = progress.data?.percent
  return (
    <section className="svc-stack">
      <h3>{t('progress')}</h3>
      <ProgressOptions mode={mode} level={level} setMode={setMode} setLevel={setLevel} />
      {progress.isError ? (
        <Problem reason={progress.error} />
      ) : progress.isPending ? (
        <Loading />
      ) : (
        <div className="idea-gauge" role="status">
          {percent == null ? (
            <strong>{t('noScore')}</strong>
          ) : (
            <>
              <progress aria-label={t('progress')} max={100} value={percent} />
              <strong>{percent.toLocaleString(locale, { maximumFractionDigits: 2 })}%</strong>
            </>
          )}
        </div>
      )}
      <p className="small muted">{t('progressHint')}</p>
      {list.isError ? (
        <Problem reason={list.error} />
      ) : list.isPending ? (
        <Loading />
      ) : list.items.length === 0 ? (
        <p>{t('none')}</p>
      ) : (
        list.items.map((row) => (
          <div className="svc-between idea-relation" key={row.id}>
            <div>
              <Link to={path('/i/' + row.issue.key)}>
                {row.issue.key} · {row.issue.summary}
              </Link>
              <p className="muted small">
                {t(levelName(row.level))} · {t(row.category)} · {t('points')} {row.points ?? '—'}
              </p>
            </div>
            {canEdit && (
              <button
                type="button"
                className="button compact"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate({
                    path: root + '/deliveries/' + row.id,
                    options: { method: 'DELETE', version: item.version },
                  })
                }
              >
                <Unlink size={14} aria-hidden />
                {t('unlink')}
              </button>
            )}
          </div>
        ))
      )}
      <More list={list} />
      {remove.isError && (
        <Problem reason={remove.error}>
          {failure(remove.error).status === 409 ? t('linkError') : undefined}
        </Problem>
      )}
      {canEdit && (
        <AddWork
          item={item}
          done={async () => {
            await done()
          }}
        />
      )}
    </section>
  )
}
