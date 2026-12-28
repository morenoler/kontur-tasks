import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, History, Plus, Search, Settings2, WandSparkles } from 'lucide-react'
import type { AiOptions } from '../../../packages/contracts/src/ai-settings.js'
import type { AiSummary } from '../../../packages/contracts/src/ai-model.js'
import { useText, useTitle } from './locale'
import { Loading } from './frame'
import { Problem, Blank, More } from './ui'
import { useSite, usePages } from './work-context'
import { useServiceTime, useServiceQuery } from './service-common'
import { canManageTeam, canReadTeam } from './organization'
import { aiText } from './ai-text'
import { aiOptions, aiPage, aiSessions, isPending } from './ai-model'
import AiAdmin from './AiAdmin'
import AiPrompt from './AiPrompt'
import AiCurrent from './AiReview'
import './styles/service.css'
import './styles/ai.css'

function Recent() {
  const t = useText(aiText)
  const { path } = useSite()
  const time = useServiceTime()
  const list = usePages<AiSummary>(aiSessions + '?limit=10', true, (items) =>
    items.some((i) => isPending(i.state)) ? 2500 : false,
  )
  return (
    <aside className="svc-panel svc-stack ai-side">
      <h2 className="svc-actions">
        <History size={17} aria-hidden />
        {t('history')}
      </h2>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !list.items.length ? (
        <p className="small muted">{t('historyEmpty')}</p>
      ) : (
        <ol className="ai-recent">
          {list.items.map((item) => (
            <li key={item.id}>
              <Link to={path(aiPage(item.id))}>
                <strong>{t(item.mode)}</strong>
                <span className="ai-status" data-state={item.state}>
                  {t(item.state)}
                </span>
                <time dateTime={item.created_at} className="small muted">
                  {time(item.created_at)}
                </time>
              </Link>
            </li>
          ))}
        </ol>
      )}
      <More list={list} />
    </aside>
  )
}
function Home() {
  const t = useText(aiText)
  const options = useServiceQuery<AiOptions>(aiOptions)
  if (options.isError) return <Problem reason={options.error} retry={() => void options.refetch()} />
  if (!options.data) return <Loading />
  return (
    <div className="ai-home">
      {options.data.available ? (
        <AiPrompt options={options.data} />
      ) : (
        <section className="svc-panel">
          <Blank title={t('disabled')} hint={t('unavailable')} icon={WandSparkles} />
        </section>
      )}
      <Recent />
    </div>
  )
}
export default function Assistant() {
  const { id } = useParams()
  const { tenant, path } = useSite()
  const t = useText(aiText)
  const admin = id === 'settings'
  const title = t(admin ? 'admin' : 'nav')
  useTitle(title)
  if (!canReadTeam(tenant.role) || (admin && !canManageTeam(tenant.role)))
    return <Problem reason={{ status: 403 }} />
  return (
    <section className="page svc-base svc-stack ai-page">
      {id && (
        <Link className="svc-actions small" to={path(aiPage())}>
          <ArrowLeft size={15} aria-hidden />
          {t('previous')}
        </Link>
      )}
      <header className="svc-between">
        <h1>{title}</h1>
        <div className="svc-actions">
          {id && !admin && (
            <Link className="button compact" to={path(aiPage())}>
              <Plus size={15} aria-hidden />
              {t('new')}
            </Link>
          )}
          <Link className="button compact" to={path('/search')}>
            <Search size={15} aria-hidden />
            {t('manual')}
          </Link>
          {!admin && canManageTeam(tenant.role) && (
            <Link className="button compact" to={path(aiPage('settings'))}>
              <Settings2 size={15} aria-hidden />
              {t('admin')}
            </Link>
          )}
        </div>
      </header>
      {admin ? (
        <AiAdmin />
      ) : id ? (
        <AiCurrent id={id} key={id} />
      ) : (
        <>
          <p className="muted">{t('intro')}</p>
          <Home />
        </>
      )}
    </section>
  )
}
