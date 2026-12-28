import { LifeBuoy, Pencil, Plus } from 'lucide-react'
import { lazy, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { ServicePortal, ServicePortals } from '../../../packages/contracts/src/service.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { useServiceQuery, SelectField } from './service-common'
import { useText } from './locale'
import { Problem, Blank } from './ui'
import { Loading } from './frame'
import { queueText } from './queue-text'
import { serviceText } from './service-text'
import { settingsText } from './portal-settings-text'
import { PortalEditor } from './PortalEditor'
import { BrandPermissions, BrandPreview } from './BrandSettings'
import { CustomerOrganizations } from './CustomerAccess'
import { CustomerProfiles } from './CustomerProfiles'
import { customerText } from './customers-text'
import { ServiceCatalog } from './ServiceCatalog'
import './styles/service.css'

const ServiceArticles = lazy(() => import('./ServiceArticles'))
const ServiceReports = lazy(() => import('./ServiceReports'))
const ServiceChannels = lazy(() => import('./ServiceChannels'))
const SlaSettings = lazy(() => import('./SlaSettings'))
type Tab = 'portal' | 'sla' | 'clients' | 'organizations' | 'access' | 'reports' | 'channels' | 'articles'
export default function ServiceSettings({ project }: { project: ProjectDetail }) {
  const t = useText(serviceText)
  const labels = useText(settingsText)
  const queue = useText(queueText)
  const customer = useText(customerText)
  const [params, navigate] = useSearchParams()
  const selected = params.get('portal')
  const setSelected = (portal: string) => navigate({ portal, tab })
  const [edit, setEdit] = useState<ServicePortal | 'new'>()
  const portals = useServiceQuery<ServicePortals>('/service/projects/' + project.id + '/portals')
  if (portals.isError) return <Problem reason={portals.error} retry={() => void portals.refetch()} />
  if (portals.isPending) return <Loading />
  const { data, can_manage: manage } = portals.data
  const current = data.find((p) => p.id === selected) ?? data[0]
  const tabs: Tab[] = ['portal']
  if (current) tabs.push('clients', 'articles')
  if (manage && current) tabs.push('channels', 'organizations', 'access')
  if (manage) tabs.push('sla')
  tabs.push('reports')
  const tab: Tab = tabs.find((item) => item === params.get('tab')) ?? 'portal'
  const setTab = (next: Tab) => navigate({ tab: next, ...(current && { portal: current.id }) })
  return (
    <div className="svc-base svc-stack">
      <nav className="svc-tabs" aria-label={t('manage')}>
        {tabs.map((name) => (
          <button
            type="button"
            className="button plain"
            key={name}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name === 'sla' ? queue('slaTab') : name === 'organizations' ? customer(name) : t(name)}
          </button>
        ))}
      </nav>
      {tab === 'reports' ? (
        <ServiceReports project={project} />
      ) : tab === 'sla' && manage ? (
        <SlaSettings project={project} portals={data} />
      ) : (
        <>
          <header className="svc-between">
            <h2>{t('portals')}</h2>
            {manage && (
              <button type="button" className="button primary" onClick={() => setEdit('new')}>
                <Plus size={16} aria-hidden />
                {t('createPortal')}
              </button>
            )}
          </header>
          {current ? (
            <div key={current.id} className="svc-stack">
              <header className="svc-line svc-panel">
                <SelectField label={t('selectPortal')} value={current.id} onChange={setSelected}>
                  {data.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.slug}
                    </option>
                  ))}
                </SelectField>
                <span className={'badge ' + (current.enabled ? 'positive' : 'amber')}>
                  {t(current.enabled ? 'enabled' : 'disabled')}
                </span>
                {manage && (
                  <button type="button" className="button" onClick={() => setEdit(current)}>
                    <Pencil size={16} aria-hidden />
                    {t('editPortal')}
                  </button>
                )}
              </header>
              {tab === 'channels' && manage ? (
                <ServiceChannels key={current.id} portal={current} project={project} manage={manage} />
              ) : tab === 'articles' ? (
                <ServiceArticles key={current.id} portal={current} project={project} manage={manage} />
              ) : tab === 'clients' ? (
                <CustomerProfiles portal={current} manage={manage} />
              ) : tab === 'organizations' && manage ? (
                <CustomerOrganizations portal={current} />
              ) : tab === 'access' && manage ? (
                <BrandPermissions portal={current} project={project} />
              ) : (
                <>
                  {manage && <BrandPreview key={current.version} portal={current} />}
                  <ServiceCatalog portal={current} manage={manage} />
                </>
              )}
            </div>
          ) : (
            <Blank
              icon={LifeBuoy}
              title={labels(manage ? 'empty' : 'emptyRead')}
              hint={manage ? labels('emptyHint') : undefined}
            />
          )}
        </>
      )}
      {edit && manage && (
        <PortalEditor
          portal={edit === 'new' ? undefined : edit}
          project={project}
          close={() => setEdit(undefined)}
          select={setSelected}
        />
      )}
    </div>
  )
}
