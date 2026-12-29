import { useMutation } from '@tanstack/react-query'
import {
  Archive,
  ArrowLeft,
  ChevronRight,
  ClipboardCheck,
  Headphones,
  House,
  LifeBuoy,
  LogOut,
  MailCheck,
  MessageSquareText,
  MessagesSquare,
} from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Link, NavLink, Routes, Route, useParams } from 'react-router-dom'
import type { PortalCatalog, PortalSummary } from '../../../packages/contracts/src/service.js'
import { LanguageSwitch, Loading } from './frame'
import { failure } from './identity'
import { useText, useTitle } from './locale'
import { useIdentity } from './session'
import { serviceText } from './service-text'
import { teamText } from './team-text'
import { useSite } from './work-context'
import { serviceSlug, portalColor } from './portal-model'
import { useServiceQuery } from './service-common'
import { Blank, Problem } from './ui'
import { RequestForm } from './PortalForms'
import { ArticlePage } from './PortalKnowledge'
import { Approvals, ApprovalPage, PortalMessages } from './PortalInbox'
import { RequestPage, Requests } from './PortalRequests'
import { AskPage, DialoguePage } from './PortalDialogue'
import { dialogueText } from './dialogue-text'
import './styles/service.css'
import './styles/portal.css'

function theme(value: string) {
  const color = portalColor(value)
  // Keep the configured color for decoration. Light brands need darker text and buttons.
  const linear = (offset: number) => {
    const channel = parseInt(color.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
  return {
    '--portal-color': color,
    '--portal-accent': luminance <= 0.15 ? color : 'color-mix(in srgb, ' + color + ' 32%, #0c1932)',
  } as CSSProperties
}

function PortalIndex() {
  const { path } = useSite()
  const t = useText(serviceText)
  const portals = useServiceQuery<{ data: PortalSummary[] }>('/portal/portals')
  const denied = portals.isError && failure(portals.error).status === 403
  return (
    <section className="svc-stack portal-index">
      <header className="portal-head portal-welcome">
        <h1>{t('center')}</h1>
        {portals.isSuccess && !!portals.data.data.length && <p>{t('portalHint')}</p>}
      </header>
      {portals.isError ? (
        <div className={denied ? 'portal-denied' : undefined}>
          <Problem reason={portals.error} retry={() => void portals.refetch()} />
          {denied && <p>{t('noPortalsHint')}</p>}
        </div>
      ) : portals.isPending ? (
        <Loading />
      ) : portals.data.data.length ? (
        <div className="svc-grid">
          {portals.data.data.map((portal) => (
            <Link
              className="portal-card"
              key={portal.id}
              style={theme(portal.theme)}
              to={path('/portal/' + portal.slug)}
            >
              <span className="portal-mark">
                <Headphones aria-hidden size={21} />
              </span>
              <h2>{portal.name}</h2>
              <ChevronRight aria-hidden size={17} />
            </Link>
          ))}
        </div>
      ) : (
        <Blank icon={LifeBuoy} title={t('noPortals')} hint={t('noPortalsHint')} />
      )}
    </section>
  )
}

function Catalog({ route, catalog }: { route: string; catalog: PortalCatalog }) {
  const chat = useText(dialogueText)
  const { path } = useSite()
  const t = useText(serviceText)
  return (
    <section className="svc-stack portal-catalog">
      <header className="portal-head">
        <h1>{t('newRequest')}</h1>
        <p>{t(catalog.can_create ? 'createHint' : 'unavailable')}</p>
      </header>
      {catalog.can_create &&
        (catalog.services.length ? (
          <div className="svc-grid">
            {catalog.services.map((item) => (
              <div key={item.id} className={item.can_ask ? 'support-option' : undefined}>
                <Link className="portal-card" to={path(route + '/new/' + item.id)}>
                  <span className="portal-mark">
                    <MessageSquareText size={20} aria-hidden />
                  </span>
                  <h2>{item.name}</h2>
                  <ChevronRight aria-hidden size={17} />
                </Link>
                {item.can_ask && (
                  <Link
                    className="support-ask"
                    aria-label={chat('ask') + ' · ' + item.name}
                    to={path(route + '/ask/' + item.id)}
                  >
                    <MessagesSquare size={17} aria-hidden />
                    {chat('ask')}
                  </Link>
                )}
              </div>
            ))}
          </div>
        ) : (
          <Blank title={t('noServices')} />
        ))}
    </section>
  )
}
function PortalSite() {
  const { portalSlug = '' } = useParams()
  const { path } = useSite()
  const t = useText(serviceText)
  const route = '/portal/' + portalSlug
  const valid = serviceSlug(portalSlug)
  const query = useServiceQuery<PortalCatalog>(route + '/catalog', valid)
  if (!valid) return <Problem reason={{ status: 404 }} />
  if (query.isError) return <Problem reason={query.error} retry={() => void query.refetch()} />
  if (query.isPending) return <Loading />
  const { portal } = query.data
  const sections = [
    { name: 'catalog', icon: House, suffix: '' },
    { name: 'requests', icon: Archive, suffix: '/requests' },
    { name: 'approvals', icon: ClipboardCheck, suffix: '/approvals' },
    { name: 'messages', icon: MailCheck, suffix: '/messages' },
  ] as const
  return (
    <div key={portal.id} className="portal-site" style={theme(portal.theme)}>
      <div className="portal-sidebar">
        <header className="portal-brand">
          <span className="portal-mark">
            <Headphones aria-hidden size={23} />
          </span>
          <strong>{portal.name}</strong>
        </header>
        <nav className="portal-nav" aria-label={portal.name}>
          {sections.map(({ name, icon: Icon, suffix }) => (
            <NavLink key={name} to={path(route + suffix)} end={!suffix}>
              <Icon size={17} aria-hidden />
              {t(name)}
            </NavLink>
          ))}
        </nav>
      </div>
      <div className="portal-content">
        <Routes>
          <Route index element={<Catalog route={route} catalog={query.data} />} />
          <Route
            path="ask/:typeId"
            element={<AskPage route={route} catalog={query.data} refresh={() => void query.refetch()} />}
          />
          <Route path="dialogues/:dialogueId" element={<DialoguePage route={route} catalog={query.data} />} />
          <Route
            path="new/:typeId"
            element={<RequestForm route={route} catalog={query.data} refresh={() => void query.refetch()} />}
          />
          <Route path="requests" element={<Requests route={route} />} />
          <Route
            path="requests/:requestId"
            element={<RequestPage route={route} canUpload={query.data.can_upload} />}
          />
          <Route path="articles/:articleId" element={<ArticlePage route={route} />} />
          <Route path="approvals" element={<Approvals route={route} />} />
          <Route path="approvals/:approvalId" element={<ApprovalPage route={route} />} />
          <Route path="messages" element={<PortalMessages route={route} />} />
          <Route path="*" element={<Problem reason={{ status: 404 }} />} />
        </Routes>
      </div>
    </div>
  )
}
export default function Portal({ switcher }: { switcher: ReactNode }) {
  const t = useText(serviceText)
  const team = useText(teamText)
  const { tenant, path } = useSite()
  const { logout } = useIdentity()
  const leave = useMutation({ mutationFn: logout })
  useTitle(t('center') + ' · ' + tenant.name)
  return (
    <div className="portal-shell">
      <a className="skip-link" href="#content">
        {team('skip')}
      </a>
      <header className="portal-top">
        <div className="portal-wide svc-between">
          <Link className="portal-home" to={path('/portal')}>
            <img src="/mark.svg" width={32} height={32} alt="" />
            {t('center')}
          </Link>
          {tenant.role !== 'customer' && (
            <Link
              className="button plain compact portal-workspace"
              to={path('/home')}
              aria-label={t('workspace')}
              title={t('workspace')}
            >
              <ArrowLeft size={16} aria-hidden />
              <span>{t('workspace')}</span>
            </Link>
          )}
          <div className="svc-line portal-actions">
            {switcher}
            <LanguageSwitch />
            <button
              type="button"
              className="icon-button"
              disabled={leave.isPending}
              aria-label={t('logOut')}
              title={t('logOut')}
              onClick={() => leave.mutate()}
            >
              <LogOut size={17} aria-hidden />
            </button>
          </div>
        </div>
      </header>
      <main className="portal-wide svc-base" tabIndex={-1} id="content">
        {leave.isError && <Problem reason={leave.error} />}
        <Routes>
          <Route path="portal" element={<PortalIndex />} />
          <Route path="portal/:portalSlug/*" element={<PortalSite />} />
          <Route path="*" element={<Problem reason={{ status: 404 }} />} />
        </Routes>
      </main>
    </div>
  )
}
