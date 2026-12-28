import {
  Activity,
  CalendarClock,
  Pencil,
  Plus,
  Server,
  Workflow,
  RadioTower,
  TriangleAlert,
  SearchCheck,
} from 'lucide-react'
import { lazy, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { OpsService, OpsServiceList } from '../../../packages/contracts/src/ops-services.js'
import { useFeature } from './features'
import { Loading } from './frame'
import { Blank, More, Problem } from './ui'
import { usePages } from './work-context'
import { useText } from './locale'
import { opsText } from './ops-text'
import type { OpsTab } from './ops-model'
import { useServiceQuery, SelectField } from './service-common'
import { OpsServiceEditor } from './OpsServiceEditor'
import OpsOverview from './OpsOverview'
import OpsDuty from './OpsDuty'
import './styles/service.css'
import './styles/ops.css'

const OpsIncidents = lazy(() => import('./OpsIncidents'))
const OpsProblems = lazy(() => import('./OpsProblems'))
const OpsChanges = lazy(() => import('./OpsChanges'))
const OpsSources = lazy(() => import('./OpsSources'))
const tabs = [
  { id: 'overview', icon: Server },
  { id: 'duty', icon: CalendarClock },
  { id: 'incidents', icon: TriangleAlert },
  { id: 'problems', icon: SearchCheck },
  { id: 'changes', icon: Workflow },
  { id: 'connections', icon: RadioTower },
] as const
export default function Ops({ project }: { project: ProjectDetail }) {
  const t = useText(opsText)
  const [params, setParams] = useSearchParams()
  const goals = useFeature('GOALS')
  const [editor, setEditor] = useState<OpsService | 'new'>()
  const rows = usePages<OpsService>(
    '/ops/services?project_id=' + project.id + '&limit=100',
    true,
    () => 60000,
  )
  const requested = params.get('service')
  const current = requested ? rows.items.find((row) => row.id === requested) : rows.items[0]
  const direct = useServiceQuery<OpsService>(
    '/ops/services/' + encodeURIComponent(requested ?? ''),
    !!requested && rows.isSuccess && !current,
  )
  const service =
    current ?? (direct.isSuccess && direct.data.project_id === project.id ? direct.data : undefined)
  const can = rows.isSuccess && (rows.data.pages[0] as OpsServiceList).can_manage
  const options = service && !current ? [service, ...rows.items] : rows.items
  const select = (id: string, tab: OpsTab = 'overview') => setParams({ service: id, tab })
  const open = (id?: string) => {
    if (service) setParams({ service: service.id, tab: 'incidents', ...(id ? { incident: id } : {}) })
  }
  const active = tabs.find((tab) => tab.id === params.get('tab'))?.id ?? 'overview'
  if (rows.isError) return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  if (rows.isPending) return <Loading />
  return (
    <section className="svc-base svc-stack ops-shell" aria-label={t('nav')}>
      <div className="svc-between ops-header">
        {options.length ? (
          <SelectField label={t('current')} value={service?.id ?? ''} onChange={(v) => select(v)}>
            {!service && (
              <option value="" disabled>
                {t('pick')}
              </option>
            )}
            {options.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </SelectField>
        ) : (
          <h2>{t('services')}</h2>
        )}
        <div className="svc-actions">
          {service?.can_manage && (
            <button type="button" className="button" onClick={() => setEditor(service)}>
              <Pencil size={15} aria-hidden />
              {t('editService')}
            </button>
          )}
          {can && goals && (
            <button type="button" className="button primary" onClick={() => setEditor('new')}>
              <Plus size={16} aria-hidden />
              {t('addService')}
            </button>
          )}
        </div>
      </div>
      <More list={rows} />
      {can && !goals && <p className="field-hint">{t('needGoals')}</p>}
      {!service ? (
        requested ? (
          direct.isPending ? (
            <Loading />
          ) : (
            <Problem reason={direct.error ?? { status: 404 }} />
          )
        ) : (
          <Blank title={t('empty')} icon={Activity} hint={can && goals ? t('emptyHint') : t('serviceHint')} />
        )
      ) : (
        <>
          <nav className="ops-tabs" aria-label={t('services')}>
            {tabs
              .filter((tab) => tab.id !== 'connections' || service.can_manage)
              .map(({ id, icon: Icon }) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={id === active}
                  onClick={() => select(service.id, id)}
                >
                  <Icon size={16} aria-hidden />
                  {t(id)}
                </button>
              ))}
          </nav>
          {active === 'incidents' ? (
            <OpsIncidents
              key={service.id}
              project={project}
              service={service}
              incident={params.get('incident')}
              open={open}
            />
          ) : active === 'problems' ? (
            <OpsProblems key={service.id} service={service} open={open} />
          ) : active === 'changes' ? (
            <OpsChanges key={service.id} project={project} service={service} />
          ) : active === 'connections' ? (
            <OpsSources key={service.id} service={service} />
          ) : active === 'duty' ? (
            <OpsDuty key={service.id} service={service} />
          ) : (
            <OpsOverview key={service.id} service={service} />
          )}
        </>
      )}
      {editor && can && (
        <OpsServiceEditor
          projectId={project.id}
          service={editor === 'new' ? undefined : editor}
          close={() => setEditor(undefined)}
          select={select}
        />
      )}
    </section>
  )
}
