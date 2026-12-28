import { Archive, ArchiveRestore, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import type {
  LifecycleAction,
  LifecycleItem,
  LifecycleQuery,
  LifecycleResult,
} from '../../../packages/contracts/src/lifecycle.js'
import type { IssueDetail, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { failure } from './identity'
import { issueRoute } from './issue-model'
import { useLocale, useText } from './locale'
import { formatDate, hasProjectPermission, projectRoute } from './projects'
import { Blank, Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, usePages, useRefreshAccess, useSite } from './work-context'

const words = {
  storage: ['Архив и корзина', 'Archive and trash'],
  ARCHIVED: ['Архив задач', 'Archived issues'],
  TRASH: ['Корзина', 'Trash'],
  ACTIVE: ['Активные задачи', 'Active issues'],
  archive: ['В архив', 'Archive'],
  delete: ['В корзину', 'Move to trash'],
  unarchive: ['Вернуть из архива', 'Unarchive'],
  restore: ['Восстановить', 'Restore'],
  archiveHint: [
    'Задача и активные подзадачи исчезнут с досок и из поиска. По прямой ссылке их можно будет прочитать.',
    'This issue and its active subtasks will leave boards and search. Direct links will remain read-only.',
  ],
  deleteHint: [
    'Задача и её подзадачи будут скрыты. Через 30 суток их содержимое будет удалено без возможности восстановления.',
    'This issue and its subtasks will be hidden. Their contents will be permanently deleted after 30 days.',
  ],
  recovery: [
    'Вернутся только подзадачи, скрытые вместе с этой задачей. Состояние архива сохранится.',
    'Only subtasks hidden together with this issue will return. Prior archive state is preserved.',
  ],
  sprint: [
    'Сначала явно снимите задачу с активного спринта.',
    'Remove the issue from the active sprint first.',
  ],
  conflict: [
    'Проверьте состояние родителя, доступ и схему задачи. Затем обновите список.',
    'Check the parent, permissions and issue scheme, then refresh the list.',
  ],
  hidden: ['Пока здесь нет задач', 'No issues here yet'],
  child: ['Вместе с родителем', 'With parent'],
  until: ['Восстановление до', 'Restore until'],
  count: ['Обработано задач', 'Issues affected'],
} as const

type Entry = Pick<LifecycleItem, 'id' | 'key' | 'summary' | 'version'>
type Bucket = LifecycleQuery['state']
const icons = { archive: Archive, delete: Trash2, unarchive: ArchiveRestore, restore: ArchiveRestore }

function Confirm({
  action,
  row,
  done,
  close,
}: {
  action: LifecycleAction
  row: Entry
  done: (result: LifecycleResult) => void
  close: () => void
}) {
  const t = useText(words)
  const { notify } = useSite()
  const refresh = useRefreshAccess()
  const save = useCommand<LifecycleResult>(async (result) => {
    done(result)
    await refresh()
    notify(t(result.state) + ' · ' + t('count') + ' ' + result.changed_count)
  })
  const reason = failure(save.error)
  const removing = action === 'delete'
  const active = reason.errors?.some((e) => e.code === 'REMOVE_FROM_ACTIVE_SPRINT')
  return (
    <Dialog title={t(action)} onClose={close} busy={save.isPending} size="small">
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!save.isPending)
            save.mutate({
              path: '/issues/' + row.id + (removing ? '' : '/' + action),
              options: { method: removing ? 'DELETE' : 'POST', version: row.version },
            })
        }}
      >
        <strong className="lifecycle-title">
          {row.key} · {row.summary}
        </strong>
        <p>{t(removing ? 'deleteHint' : action === 'archive' ? 'archiveHint' : 'recovery')}</p>
        {save.isError &&
          (active || reason.status === 409 || reason.status === 422 ? (
            <p role="alert">{t(active ? 'sprint' : 'conflict')}</p>
          ) : (
            <Problem reason={save.error} />
          ))}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} danger={removing} icon={icons[action]}>
            {t(action)}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function LifecycleActions({ issue, project }: { issue: IssueDetail; project: ProjectDetail }) {
  const t = useText(words)
  const [action, choose] = useState<LifecycleAction | null>(null)
  const navigate = useNavigate()
  const { path } = useSite()
  const list = path(projectRoute(project, 'list'))
  if (project.archived_at) return null
  if (issue.archived_at)
    return hasProjectPermission(project, 'issue.archive') ? (
      <Link to={list + '?lifecycle=ARCHIVED'} className="button compact">
        <Archive size={15} aria-hidden />
        {t('ARCHIVED')}
      </Link>
    ) : null
  return (
    <>
      {(['archive', 'delete'] as const).map((name) => {
        const Icon = icons[name]
        return (
          issue.permissions.includes('issue.' + name) && (
            <button
              key={name}
              type="button"
              className="icon-button"
              title={t(name)}
              aria-label={t(name)}
              onClick={() => choose(name)}
            >
              <Icon size={16} aria-hidden />
            </button>
          )
        )
      })}
      {action && (
        <Confirm
          action={action}
          row={issue}
          close={() => choose(null)}
          done={(result) => {
            choose(null)
            navigate(list + '?lifecycle=' + result.state, { replace: true })
          }}
        />
      )}
    </>
  )
}

function Entries({ project, state }: { project: ProjectDetail; state: Bucket }) {
  const t = useText(words)
  const { session, path } = useSite()
  const { locale } = useLocale()
  const list = usePages<LifecycleItem>('/projects/' + project.id + '/lifecycle?state=' + state)
  const [row, choose] = useState<LifecycleItem | null>(null)
  const action = state === 'TRASH' ? 'restore' : 'unarchive'
  if (list.isPending) return <Loading />
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  if (!list.items.length) return <Blank icon={state === 'TRASH' ? Trash2 : Archive} title={t('hidden')} />
  return (
    <div className="lifecycle-list">
      {list.items.map((item) => (
        <article key={item.id}>
          <div>
            <div className="lifecycle-title">
              {state === 'TRASH' ? (
                <strong>{item.key}</strong>
              ) : (
                <Link className="text-action" to={path(issueRoute(item.key))}>
                  {item.key}
                </Link>
              )}{' '}
              · {item.summary}
            </div>
            <p className="muted small">
              {item.expires_at && t('until') + ' '}
              <time dateTime={item.expires_at ?? item.changed_at}>
                {formatDate(item.expires_at ?? item.changed_at, locale, session.user.timezone, true)}
              </time>
            </p>
          </div>
          {item.is_root ? (
            <button
              type="button"
              className="button compact"
              aria-label={t(action) + ' ' + item.key}
              onClick={() => choose(item)}
            >
              <ArchiveRestore size={15} aria-hidden />
              {t(action)}
            </button>
          ) : (
            <span className="muted small">{t('child')}</span>
          )}
        </article>
      ))}
      <More list={list} />
      {row && <Confirm action={action} row={row} close={() => choose(null)} done={() => choose(null)} />}
    </div>
  )
}

export function LifecycleDirectory({ project }: { project: ProjectDetail }) {
  const [params, setParams] = useSearchParams()
  const t = useText(words)
  const views = (['ARCHIVED', 'TRASH'] as const).filter((state) =>
    hasProjectPermission(project, state === 'ARCHIVED' ? 'issue.archive' : 'issue.delete'),
  )
  const current = views.find((v) => v === params.get('lifecycle'))
  const change = (state?: Bucket) => {
    const next = new URLSearchParams(params)
    if (state) next.set('lifecycle', state)
    else next.delete('lifecycle')
    setParams(next, { replace: true })
  }
  if (!views.length) return null
  const label = views.length > 1 ? t('storage') : t(views[0]!)
  return (
    <>
      <button className="button compact" type="button" onClick={() => change(views[0])}>
        <Archive size={15} aria-hidden />
        {label}
      </button>
      {current && (
        <Dialog title={label} onClose={() => change()} size="wide">
          <div className="dialog-form">
            {views.length > 1 && (
              <div className="page-toolbar">
                {views.map((view) => (
                  <button
                    type="button"
                    key={view}
                    aria-pressed={view === current}
                    className={'button compact ' + (view === current ? 'primary' : '')}
                    onClick={() => change(view)}
                  >
                    {t(view)}
                  </button>
                ))}
              </div>
            )}
            <Entries project={project} key={current} state={current} />
          </div>
        </Dialog>
      )}
    </>
  )
}
