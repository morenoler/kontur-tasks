import { LayoutDashboard, RotateCcw } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { dashboardText } from './dashboard-text'
import { useFeature } from './features'
import { useText } from './locale'
import { projectReport, reportParams } from './report-location'
import { reportText } from './report-text'
import { ReportContent, reportDefaults } from './ReportDialog'
import { useSite } from './work-context'

export default function ProjectReports({ project }: { project: ProjectDetail }) {
  const [params, setParams] = useSearchParams()
  const { session, tenant, path } = useSite()
  const t = useText(reportText)
  const panels = useText(dashboardText)
  const integrations = useFeature('INTEGRATIONS')
  const source = { kind: 'PROJECT' as const, id: project.id, name: project.name }
  const section = useRef<HTMLElement>(null)
  const focus = useRef<'result' | 'form' | null>(null)
  useLayoutEffect(() => {
    if (!focus.current) return
    const selector = focus.current === 'form' ? '.report-input select' : '.report-output, [role="alert"]'
    section.current?.querySelector<HTMLElement>(selector)?.focus()
    focus.current = null
  }, [params])
  const input = projectReport(params, reportDefaults(source, session.user.timezone), integrations)
  return (
    <section ref={section} className="report-view project-section project-reports" aria-label={t('PROJECT')}>
      <header>
        <h2>{t('PROJECT')}</h2>
        <div className="actions">
          {!!params.size && (
            <button
              type="button"
              className="button compact"
              onClick={() => {
                focus.current = 'form'
                setParams({})
              }}
            >
              <RotateCcw size={15} aria-hidden />
              {t('resetSelection')}
            </button>
          )}
          {tenant.role !== 'customer' && (
            <Link className="button compact" to={path('/dashboards?project_id=' + project.id)}>
              <LayoutDashboard size={15} aria-hidden />
              {panels('dashboard')}
            </Link>
          )}
        </div>
      </header>
      {!input ? (
        <p className="note warning" role="alert" tabIndex={-1}>
          {t('invalidSelection')}
        </p>
      ) : (
        <>
          <p className="muted small">
            {t('periodZone')} · {input.timezone}
          </p>
          <ReportContent
            key={params.toString()}
            source={source}
            initial={input}
            close={() => {}}
            navigate={(next) => {
              const query = reportParams(next)
              if (query.toString() === params.toString()) {
                section.current?.querySelector<HTMLElement>('.report-output')?.focus()
                return false
              }
              focus.current = 'result'
              setParams(query)
              return true
            }}
          />
        </>
      )}
    </section>
  )
}
