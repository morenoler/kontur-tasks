import { useQuery } from '@tanstack/react-query'
import { Download, FileCheck2, FlaskConical } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type {
  SandboxPackage,
  SandboxOptions,
  SandboxPreview,
  SandboxPublished,
} from '../../../packages/contracts/src/sandbox.js'
import type { Project } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { useText, useTitle } from './locale'
import { canManageTeam } from './organization'
import { useOrganizationPermissions, useProjects } from './project-context'
import { hasProjectPermission, projectRoute } from './projects'
import { autoMap, maxPackageBytes, readPackage, targetPlan, type Mapping } from './sandbox-model'
import { sandboxText } from './sandbox-text'
import { PackageInfo, SandboxMappings } from './SandboxMappings'
import { SandboxReview } from './SandboxReview'
import { Blank, More, Problem, Submit } from './ui'
import { useCommand, useSite } from './work-context'
import './styles/sandbox.css'

function download(data: SandboxPackage, key: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'kontur-' + key + '-config-v' + data.format + '.json'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
type TransferProps = {
  project: Project
  options: SandboxOptions
  lock: (saving: boolean) => void
  busy: boolean
}
function Transfer({ project, options, busy, lock }: TransferProps) {
  const t = useText(sandboxText)
  const { notify, path } = useSite()
  const perms = useOrganizationPermissions()
  const [file, setFile] = useState<SandboxPackage | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [form, setForm] = useState<Mapping>()
  const [published, finish] = useState<SandboxPublished>()
  const [reading, wait] = useState(false)
  const downloadFile = useCommand<SandboxPackage>((data) => {
    download(data, project.key)
    notify(t('downloaded'))
  })
  const review = useCommand<SandboxPreview>((report) => {
    if (report.missing.length) {
      setForm((previous) => {
        if (!previous) return previous
        const replacements = [
          ...previous.replacements,
          ...report.missing
            .filter((id) => !previous.replacements.some((move) => move.from_status_id === id))
            .map((id) => ({ from_status_id: id, to_status_id: '' })),
        ]
        return { ...previous, replacements }
      })
    }
  })
  function update(next: Mapping) {
    review.reset()
    setForm(next)
  }
  async function load(file?: File) {
    wait(true)
    setFile(null)
    setForm(undefined)
    finish(undefined)
    setInvalid(false)
    review.reset()
    try {
      if (!file) return
      const data = file.size <= maxPackageBytes && readPackage(await file.text())
      if (!data) {
        setInvalid(true)
        return
      }
      setFile(data)
      setForm(autoMap(data, options))
    } catch {
      setInvalid(true)
    } finally {
      wait(false)
    }
  }
  const body = file && form ? targetPlan(file, options, form) : null
  const large = body ? new Blob([JSON.stringify(body)]).size > maxPackageBytes : false
  const editing = busy || review.isPending || reading
  return (
    <>
      <section className="sandbox-summary">
        <header>
          <h2>
            {t('target')} · {project.key}
          </h2>
          <span>
            {t(options.sandbox ? 'sandbox' : 'instance')} · {t('channel')} {options.channel}
          </span>
        </header>
        {options.sandbox && <p className="note warning">{t('blocked')}</p>}
        <p>{t('transferHint')}</p>
        <div className="sandbox-actions">
          <button
            className="button"
            type="button"
            disabled={editing || downloadFile.isPending}
            onClick={() =>
              downloadFile.mutate({
                path: '/sandbox/export',
                options: { method: 'POST', body: { project_id: project.id } },
              })
            }
          >
            <Download size={16} aria-hidden />
            {t('download')}
          </button>
          {hasProjectPermission(project, 'issue.create') && perms.data?.permissions.includes('bulk.use') && (
            <Link to={path(projectRoute(project, 'list'))} title={t('jiraHint')}>
              {t('jira')}
            </Link>
          )}
        </div>
        {downloadFile.isError && <Problem reason={downloadFile.error} />}
      </section>
      <div>
        <label className="field">
          {t('upload')}
          <input
            type="file"
            accept=".json,application/json"
            className="control"
            disabled={editing}
            aria-describedby="sandbox-accept"
            onChange={(e) => void load(e.target.files?.[0])}
          />
        </label>
        <small id="sandbox-accept" className="muted">
          {t('fileHint')}
        </small>
        {invalid && (
          <p role="alert" className="note warning">
            {t('invalid')}
          </p>
        )}
      </div>
      {published ? (
        <section className="sandbox-review" role="status">
          <h2>{t('result')}</h2>
          <p>
            {t('versions')} · {published.project_version} / {published.policy_version} /{' '}
            {published.workflow_revision}
          </p>
          <Link to={path(projectRoute(project))}>
            {t('open')} · {project.key}
          </Link>
        </section>
      ) : (
        file &&
        form && (
          <>
            <PackageInfo data={file} />
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (body && !large && !editing)
                  review.mutate({ path: '/sandbox/preview', options: { method: 'POST', body } })
              }}
            >
              <fieldset className="sandbox-edit" disabled={editing}>
                <SandboxMappings form={form} data={file} options={options} update={update} />
                {!body && <p className="muted small">{t('incomplete')}</p>}
                {large && (
                  <p role="alert" className="note warning">
                    {t('oversize')}
                  </p>
                )}
                <Submit disabled={!body || large || editing} busy={review.isPending} icon={FileCheck2}>
                  {t('check')}
                </Submit>
              </fieldset>
            </form>
            {review.isError && <Problem reason={review.error} />}
            {review.isSuccess && (
              <SandboxReview
                key={review.data.id}
                report={review.data}
                projectKey={project.key}
                lock={lock}
                onPublished={(result) => {
                  finish(result)
                  lock(false)
                }}
              />
            )}
          </>
        )
      )}
    </>
  )
}
export default function Sandbox() {
  const t = useText(sandboxText)
  const { key, api, tenant } = useSite()
  useTitle(t('name'))
  const [params, change] = useSearchParams()
  const [busy, lock] = useState(false)
  const projects = useProjects()
  const allowed = canManageTeam(tenant.role)
  const targets = projects.isError
    ? []
    : projects.items.filter((p) => !p.archived_at && hasProjectPermission(p, 'project.configure'))
  const project = targets.find((p) => p.id === params.get('project_id'))
  const resource = '/sandbox/options?project_id=' + project?.id
  const options = useQuery({
    queryKey: [...key, resource],
    enabled: !!project && allowed,
    gcTime: 0,
    queryFn: ({ signal }) => api.request<SandboxOptions>(resource, { signal }),
  })
  if (!allowed) return <Problem reason={{ status: 403 }} />
  return (
    <section className="page sandbox-page">
      <header>
        <h1>{t('name')}</h1>
        <p className="muted">{t('chooseHint')}</p>
      </header>
      {projects.isPending ? (
        <Loading />
      ) : projects.isError ? (
        <Problem reason={projects.error} retry={() => void projects.refetch()} />
      ) : (
        <>
          <label className="field">
            {t('choose')}
            <select
              className="control"
              disabled={busy}
              value={project?.id ?? ''}
              onChange={(e) => change(e.target.value ? { project_id: e.target.value } : {})}
            >
              <option value="">{t('chooseProject')}</option>
              {targets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.key} · {p.name}
                </option>
              ))}
            </select>
          </label>
          <More list={projects} />
          {!targets.length && !projects.hasNextPage && <Blank title={t('noProjects')} icon={FlaskConical} />}
          {project &&
            (options.isPending ? (
              <Loading />
            ) : options.isError ? (
              <Problem reason={options.error} retry={() => void options.refetch()} />
            ) : (
              <Transfer key={project.id} project={project} options={options.data} busy={busy} lock={lock} />
            ))}
        </>
      )}
    </section>
  )
}
