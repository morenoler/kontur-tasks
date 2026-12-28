import { ArrowDown, ArrowUp, ListFilter, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type {
  QueueColumn,
  QueueList,
  QueueRequest,
  QueueRequests,
  QueueSort,
  ServiceQueue,
} from '../../../packages/contracts/src/service-queues.js'
import { queueSorts } from '../../../packages/contracts/src/service-queue-options.js'
import { queueTree } from './queue-model'
import { queueText } from './queue-text'
import { QueueEditor, RemoveQueue } from './QueueEditor'
import { Budget } from './SlaCycles'
import { AgentRequest } from './AgentRequest'
import { useDebounced, useInvalidate, usePages } from './work-context'
import { common, useText } from './locale'
import { useCatalogLabel } from './project-context'
import { Blank, More, Problem, SearchBox } from './ui'
import { serviceChannels, useServiceTime } from './service-common'
import { Loading } from './frame'
import './styles/service.css'

function QueueTable({ queue, open }: { queue: ServiceQueue; open: (id: string) => void }) {
  const t = useText(queueText)
  const base = useText(common)
  const label = useCatalogLabel()
  const time = useServiceTime()
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim().slice(0, 255))
  const [sort, setSort] = useState<QueueSort>('sla')
  const [ascending, setAscending] = useState(true)
  const query = new URLSearchParams({ sort, direction: ascending ? 'asc' : 'desc', limit: '50' })
  if (q) query.set('q', q)
  const rows = usePages<QueueRequest>('/service/queues/' + queue.id + '/requests?' + query, true, () => 30000)
  const total = (rows.data?.pages[0] as QueueRequests | undefined)?.total
  function cell(row: QueueRequest, column: QueueColumn) {
    switch (column) {
      case 'key':
      case 'summary':
        return row[column]
      case 'status':
      case 'priority':
        return label(row[column])
      case 'assignee':
        return row.assignee?.name ?? t('unassigned')
      case 'created':
      case 'updated':
        return time(row[column])
      case 'channel': {
        const source = serviceChannels.find((channel) => channel === row.channel)
        return source ? t(source) : '—'
      }
      case 'FIRST_RESPONSE':
      case 'RESOLUTION':
        return <Budget cycle={row.cycles.find((c) => c.metric === column)} />
    }
  }
  return (
    <>
      <div className="svc-line svc-toolbar">
        <SearchBox
          value={search}
          onChange={(value) => setSearch(value.slice(0, 255))}
          label={t('search')}
          clear={base('delete')}
        />
        <div className="svc-line">
          <select
            className="control"
            aria-label={t('sort')}
            value={sort}
            onChange={(event) => {
              setSort(event.target.value as QueueSort)
              setAscending(true)
            }}
          >
            {queueSorts.map((item) => (
              <option key={item} value={item}>
                {t(item)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button"
            onClick={() => setAscending(!ascending)}
            aria-label={t(ascending ? 'asc' : 'desc')}
            title={t(ascending ? 'asc' : 'desc')}
          >
            {ascending ? <ArrowUp size={16} /> : <ArrowDown size={16} />}
          </button>
        </div>
        {rows.isSuccess && (
          <span className="small muted" role="status">
            {t('total')} · {total}
          </span>
        )}
      </div>
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : !rows.items.length ? (
        <Blank title={t('noRequests')} hint={t('noRequestsHint')} />
      ) : (
        <>
          <div className="svc-scroll" role="region" aria-label={t('requests')} tabIndex={0}>
            <table className="svc-table svc-request-table" aria-label={queue.name}>
              <thead>
                <tr>
                  {queue.columns.map((col) => (
                    <th key={col} scope="col">
                      {t(col)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.items.map((row) => (
                  <tr key={row.id} onClick={() => open(row.id)}>
                    {queue.columns.map((col, i) => (
                      <td key={col} className={'svc-col-' + col} data-label={t(col)}>
                        {i === 0 ? (
                          <button
                            className="svc-link"
                            type="button"
                            aria-label={t('view') + ' · ' + row.key + ' · ' + row.summary}
                            onClick={(event) => {
                              event.stopPropagation()
                              open(row.id)
                            }}
                          >
                            {cell(row, col)}
                          </button>
                        ) : (
                          cell(row, col)
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <More list={rows} />
        </>
      )}
    </>
  )
}
export default function ServiceQueues({ project }: { project: ProjectDetail }) {
  const t = useText(queueText)
  const refresh = useInvalidate()
  const queues = usePages<ServiceQueue>(
    '/service/queues?project_id=' + project.id + '&limit=100',
    true,
    () => 30000,
  )
  const manage = (queues.data?.pages[0] as QueueList | undefined)?.can_manage
  const [params, setParams] = useSearchParams()
  const id = params.get('queue')
  const request = params.get('request')
  const [editing, setEditing] = useState<
    { action: 'new' } | { action: 'edit' | 'delete'; queue: ServiceQueue }
  >()
  const selected =
    queues.items.find((row) => row.id === id) ?? queues.items.find((row) => row.is_default) ?? queues.items[0]
  function select(queue: string, id?: string) {
    const next = new URLSearchParams(params)
    if (queue) next.set('queue', queue)
    else next.delete('queue')
    if (id) next.set('request', id)
    else next.delete('request')
    setParams(next, { replace: !!request })
  }
  const close = () => setEditing(undefined)
  if (queues.isError) return <Problem reason={queues.error} retry={() => void queues.refetch()} />
  if (queues.isPending) return <Loading />
  return (
    <div className="svc-base svc-queues">
      <aside className="svc-panel svc-stack">
        <header className="svc-between">
          <h2>{t('queues')}</h2>
          <button
            type="button"
            title={t('reload')}
            aria-label={t('reload')}
            className="icon-button"
            disabled={queues.isFetching}
            onClick={() => void refresh('/service/queues', '/service/requests')}
          >
            <RefreshCw aria-hidden size={16} />
          </button>
        </header>
        <nav className="svc-tree" aria-label={t('queues')}>
          {queueTree(queues.items).map(({ queue, level }) => (
            <button
              type="button"
              key={queue.id}
              aria-current={selected?.id === queue.id ? 'page' : undefined}
              onClick={() => select(queue.id)}
              style={{ paddingInlineStart: 8 + Math.min(level, 5) * 14 }}
            >
              {level > 0 && <span aria-hidden>↳</span>}
              <span>{queue.name}</span>
              <b>{queue.count}</b>
            </button>
          ))}
        </nav>
        <More list={queues} />
        {manage && (
          <button type="button" className="button" onClick={() => setEditing({ action: 'new' })}>
            <Plus size={16} aria-hidden />
            {t('new')}
          </button>
        )}
      </aside>
      {selected ? (
        <section className="svc-stack">
          <header className="svc-between">
            <h2>{selected.name}</h2>
            {manage && (
              <div className="svc-line">
                <button
                  type="button"
                  aria-label={t('edit')}
                  title={t('edit')}
                  className="icon-button"
                  onClick={() => setEditing({ action: 'edit', queue: selected })}
                >
                  <Pencil size={16} aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label={t('delete')}
                  title={t('delete')}
                  className="icon-button"
                  disabled={selected.is_default}
                  onClick={() => setEditing({ action: 'delete', queue: selected })}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            )}
          </header>
          {selected.jql && (
            <div className="small muted svc-line">
              <ListFilter size={16} aria-hidden />
              {selected.jql}
            </div>
          )}
          <QueueTable queue={selected} key={selected.id} open={(id) => select(selected.id, id)} />
        </section>
      ) : (
        <Blank title={t('noQueues')} />
      )}
      {manage &&
        editing &&
        (editing.action === 'delete' ? (
          <RemoveQueue queue={editing.queue} close={close} select={select} />
        ) : (
          <QueueEditor
            projectId={project.id}
            queues={queues.items}
            queue={editing.action === 'edit' ? editing.queue : undefined}
            close={close}
            select={select}
          />
        ))}
      {request && (
        <AgentRequest key={request} project={project} id={request} close={() => select(selected?.id ?? '')} />
      )}
    </div>
  )
}
