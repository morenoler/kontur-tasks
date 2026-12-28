import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Inbox, MessageSquareQuote, Plus, Upload, Users } from 'lucide-react'
import type { DiscoveryConfig } from '../../../packages/contracts/src/discovery.js'
import type {
  FeedbackSource,
  FeedbackSummary,
  SignalSummary,
} from '../../../packages/contracts/src/feedback.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { useText, useTitle } from './locale'
import { useDebounced, usePages, useSite } from './work-context'
import { Loading } from './frame'
import { Blank, More, Problem, SearchBox } from './ui'
import { SelectField, useServiceTime } from './service-common'
import { feedbackText } from './feedback-text'
import { inboxPath } from './feedback-model'
import { discoveryPath } from './discovery-model'
import FeedbackSourceForm from './FeedbackSourceForm'
import FeedbackImport from './FeedbackImport'
import FeedbackDetails, { AccessLabel } from './FeedbackDetails'
import FeedbackCompose from './FeedbackCompose'
import FeedbackSignal, { SignalRow } from './FeedbackSignal'
import './styles/feedback.css'

type SelectRow = { project: string; open: (id: string) => void }
function Incoming({ project, open }: SelectRow) {
  const t = useText(feedbackText)
  const time = useServiceTime()
  const [text, search] = useState('')
  const q = useDebounced(text.trim())
  const [status, change] = useState('')
  const filters = new URLSearchParams({ limit: '50' })
  if (q) filters.set('q', q)
  if (status) filters.set('status', status)
  const list = usePages<FeedbackSummary>(inboxPath(project) + '/items?' + filters, true, () => 30000)
  return (
    <>
      <div className="feedback-filters">
        <SearchBox label={t('search')} clear={t('clear')} value={text} onChange={search} />
        <SelectField label={t('access')} value={status} onChange={change}>
          <option value="">{t('all')}</option>
          {(['PRIVATE', 'SHARED'] as const).map((code) => (
            <option value={code} key={code}>
              {t(code)}
            </option>
          ))}
        </SelectField>
      </div>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : list.items.length ? (
        <ul className="feedback-rows">
          {list.items.map((item) => (
            <li key={item.id}>
              <button className="feedback-incoming" type="button" onClick={() => open(item.id)}>
                <span className="feedback-row">
                  <strong>
                    {item.author} · {item.organization}
                  </strong>
                  <span className="small muted">
                    {item.source.name} · {item.external_key}
                  </span>
                </span>
                <span className="feedback-row">
                  <AccessLabel approved={item.approved_at} />
                  <span className="small muted">{time(item.occurred_at)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : q || status ? (
        <Blank icon={Inbox} title={t('noResults')}>
          <button
            type="button"
            className="button"
            onClick={() => {
              search('')
              change('')
            }}
          >
            {t('reset')}
          </button>
        </Blank>
      ) : (
        <Blank icon={Inbox} title={t('noFeedback')} />
      )}
      <More list={list} />
    </>
  )
}

function SignalList({ project, open }: SelectRow) {
  const t = useText(feedbackText)
  const list = usePages<SignalSummary>(inboxPath(project) + '/signals', true, () => 30000)
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  if (list.isPending) return <Loading />
  return (
    <>
      {!list.items.length ? (
        <Blank title={t('noSignals')} icon={MessageSquareQuote} />
      ) : (
        <ul className="feedback-rows">
          {list.items.map((row) => (
            <li key={row.id} className="svc-panel">
              <SignalRow item={row} open={() => open(row.id)} />
            </li>
          ))}
        </ul>
      )}
      <More list={list} />
    </>
  )
}

type Editor =
  { kind: 'source' } | { kind: 'import'; source?: FeedbackSource } | { kind: 'compose'; item?: string }
export default function Feedback({ project, config }: { project: ProjectDetail; config: DiscoveryConfig }) {
  const t = useText(feedbackText)
  useTitle(project.name + ' · ' + t('feedback'))
  const { path } = useSite()
  const navigate = useNavigate()
  const [params, replace] = useSearchParams()
  const [editor, show] = useState<Editor>()
  const tab = params.get('tab')
  const signal = params.get('signal')
  const item = params.get('item')
  const sources = usePages<FeedbackSource>(inboxPath(project.id) + '/sources?limit=100')
  const hasSources = sources.items.length > 0 || sources.hasNextPage
  const canImport = hasSources || config.can_edit
  const mode =
    tab === 'signals' || signal ? 'signals' : tab === 'sources' && canImport ? 'sources' : 'incoming'
  const tabs = ['incoming', 'signals', ...(canImport ? ['sources' as const] : [])] as const
  function view(tab: string, details: Record<string, string> = {}) {
    show(undefined)
    replace({ tab, ...details })
  }
  const openItem = (id: string) => view('incoming', { item: id })
  const openSignal = (id: string) => view('signals', { signal: id })
  const close = () => show(undefined)
  return (
    <div className="page svc-base svc-stack idea-page feedback-page">
      <Link className="idea-back" to={path(discoveryPath(project.key))}>
        <ArrowLeft size={15} aria-hidden />
        {t('back')} · {project.name}
      </Link>
      <header className="svc-between">
        <h1>{t('feedback')}</h1>
        <div className="svc-actions">
          {config.can_edit && (
            <button type="button" className="button" onClick={() => show({ kind: 'source' })}>
              <Plus size={16} aria-hidden />
              {t('newSource')}
            </button>
          )}
          {config.can_edit && (
            <button type="button" className="button" onClick={() => show({ kind: 'compose' })}>
              <MessageSquareQuote size={16} aria-hidden />
              {t('compose')}
            </button>
          )}
          {hasSources && (
            <button type="button" className="button primary" onClick={() => show({ kind: 'import' })}>
              <Upload size={16} aria-hidden />
              {t('import')}
            </button>
          )}
        </div>
      </header>
      <p className="muted">{t('intro')}</p>
      <nav className="idea-navigation" aria-label={t('feedback')}>
        {tabs.map((key) => {
          const Icon = key === 'signals' ? MessageSquareQuote : key === 'incoming' ? Inbox : Users
          return (
            <Link key={key} to={'?tab=' + key} aria-current={key === mode ? 'page' : undefined}>
              <Icon size={16} aria-hidden />
              {t(key)}
            </Link>
          )
        })}
      </nav>
      {sources.isError && <Problem reason={sources.error} retry={() => void sources.refetch()} />}
      {mode === 'incoming' ? (
        <>
          {config.can_edit && sources.isSuccess && !hasSources && (
            <p className="svc-group">{t('sourceFirst')}</p>
          )}
          <Incoming project={project.id} open={openItem} />
        </>
      ) : mode === 'signals' ? (
        <SignalList project={project.id} open={openSignal} />
      ) : (
        <>
          {sources.isPending ? (
            <Loading />
          ) : !hasSources ? (
            <Blank title={t('noSources')} />
          ) : (
            <ul className="feedback-rows">
              {sources.items.map((source) => (
                <li key={source.id} className="svc-between svc-panel">
                  <div className="feedback-row">
                    <strong>{source.name}</strong>
                    <span className="small muted">
                      {t('sourceOwner')} · {source.owner?.name ?? t('unavailable')}
                    </span>
                  </div>
                  {source.owner && (
                    <button type="button" className="button" onClick={() => show({ kind: 'import', source })}>
                      {t('import')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <More list={sources} />
        </>
      )}
      {editor?.kind === 'source' && config.can_edit ? (
        <FeedbackSourceForm
          project={project.id}
          close={close}
          created={(source) => show({ kind: 'import', source })}
        />
      ) : editor?.kind === 'import' && canImport ? (
        <FeedbackImport
          project={project.id}
          initial={editor.source}
          close={close}
          saved={(id) => (id ? openItem(id) : view('incoming'))}
        />
      ) : editor?.kind === 'compose' && config.can_edit ? (
        <FeedbackCompose initial={editor.item} project={project.id} close={close} saved={openSignal} />
      ) : item ? (
        <FeedbackDetails
          key={item}
          id={item}
          project={project.id}
          canEdit={config.can_edit}
          close={() => view('incoming')}
          compose={(id) => show({ kind: 'compose', item: id })}
        />
      ) : signal ? (
        <FeedbackSignal
          key={signal}
          id={signal}
          projectKey={project.key}
          config={config}
          close={() => view('signals')}
          open={openItem}
          created={(idea) => navigate(path(discoveryPath(project.key) + '?idea=' + idea.id))}
        />
      ) : null}
    </div>
  )
}
