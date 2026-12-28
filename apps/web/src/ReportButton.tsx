import { ChartNoAxesCombined } from 'lucide-react'
import { lazy, Suspense, useState } from 'react'
import type { ReportQuery } from '../../../packages/contracts/src/reports.js'
import { useOperation } from './features'
import { Loading } from './frame'
import { useText } from './locale'
import { reportText } from './report-text'
import { Dialog } from './ui'

const ReportDialog = lazy(() => import('./ReportDialog'))
export type ReportSource = {
  kind: ReportQuery['source_type']
  id: string
  name: string
  velocity?: boolean
  unit?: ReportQuery['unit'] | null
  start?: string | null
  end?: string | null
  columns?: { id: string; name: string }[]
  quick?: { id: string; name: string }[]
}
export function ReportButton(source: ReportSource) {
  const [open, setOpen] = useState(false)
  const t = useText(reportText)
  if (!useOperation('report.query')) return null
  const title = t(source.kind)
  const close = () => setOpen(false)
  const icon = source.kind === 'BOARD' || source.kind === 'FILTER'
  return (
    <>
      <button
        type="button"
        className={icon ? 'icon-button' : 'button'}
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        <ChartNoAxesCombined size={icon ? 18 : 16} />
        {!icon && title}
      </button>
      {open && (
        <Suspense
          fallback={
            <Dialog title={title} onClose={close}>
              <Loading />
            </Dialog>
          }
        >
          <ReportDialog source={source} close={close} />
        </Suspense>
      )}
    </>
  )
}
