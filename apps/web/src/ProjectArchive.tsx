import { useQuery } from '@tanstack/react-query'
import { Archive, ArchiveRestore, List } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { ArchiveImpact } from '../../../packages/contracts/src/projects.js'
import type { Issue, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink } from './issue-context'
import { StatusBadge } from './IssueParts'
import { useText } from './locale'
import { projectText } from './project-text'
import { projectRoute } from './projects'
import { Blank, Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'

function Confirmation({ project, close }: { project: ProjectDetail; close: () => void }) {
  const t = useText(projectText)
  const { key, api, path, notify } = useSite()
  const navigate = useNavigate()
  const refresh = useRefreshAccess()
  const invalidate = useInvalidate()
  const restore = !!project.archived_at
  const resource = '/projects/' + project.id
  const preview = resource + '/archive-impact'
  const impact = useQuery({
    queryKey: [...key, preview, project.version], gcTime: 0, staleTime: 0,
    queryFn: ({ signal }) => api.request<ArchiveImpact>(preview, { signal }),
  })
  const save = useCommand(async () => {
    close()
    navigate(path(projectRoute(project)), { replace: true })
    await refresh()
    notify(t(restore ? 'restoreDone' : 'archiveDone'))
  })
  const conflict = failure(save.error).status === 412 || (impact.data &&
    (impact.data.version !== project.version || impact.data.archived !== restore))
  const retry = () => { save.reset(); void invalidate('/projects') }
  const ready = impact.isSuccess && !impact.isFetching && !conflict && !save.isPending
  return <Dialog title={t(restore ? 'restoreProject' : 'archiveProject')} onClose={close} busy={save.isPending}>
    <form className="dialog-form" onKeyDown={requireConfirmation} onSubmit={(event) => {
      event.preventDefault()
      if (ready) save.mutate({
        path: resource + (restore ? '/restore' : '/archive'),
        options: { method: 'POST', version: project.version },
      })
    }}>
      <strong>{project.name} · {project.key}</strong>
      <p>{t(restore ? 'restoreHint' : 'archiveHint')}</p>
      {impact.isPending ? <Loading /> : impact.isError ? <Problem reason={impact.error} retry={retry} />
        : <p className="small muted">{t('archiveCount')} · {impact.data.visible_issues}</p>}
      {conflict ? <Problem reason={{ status: 412 }} retry={retry} /> : save.isError && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} disabled={!ready} danger={!restore} icon={restore ? ArchiveRestore : Archive}>
          {t(restore ? 'restore' : 'archive')}
        </Submit>
      </div>
    </form>
  </Dialog>
}

export function ArchiveAction({ project }: { project: ProjectDetail }) {
  const [open, setOpen] = useState(false)
  const t = useText(projectText)
  const restore = !!project.archived_at
  const Icon = restore ? ArchiveRestore : Archive
  return <>
    <button className="button compact" type="button" onClick={() => setOpen(true)}>
      <Icon size={16} aria-hidden />{t(restore ? 'restoreProject' : 'archiveProject')}
    </button>
    {open && <Confirmation project={project} close={() => setOpen(false)} />}
  </>
}

export function ArchivedList({ project }: { project: ProjectDetail }) {
  const t = useText(projectText)
  const list = usePages<Issue>('/projects/' + project.id + '/archived-issues')
  if (list.isPending) return <Loading />
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  if (!list.items.length) return <Blank icon={List} title={t('archiveNoIssues')} />
  return <section aria-label={t('list')}>
    {list.items.map((issue) => <IssueLink key={issue.id} issueKey={issue.key} className="related-link">
      <span className="issue-key">{issue.key}</span>
      <span>{issue.summary}</span>
      <StatusBadge status={issue.status} />
    </IssueLink>)}
    <More list={list} />
  </section>
}
