import { useInfiniteQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { ReportResponse } from '../../../packages/contracts/src/reports.js'
import type { IssueRef } from '../../../packages/contracts/src/types.js'
import type { Page } from './api'
import { analyticsText } from './analytics-text'
import { Loading } from './frame'
import { failure } from './identity'
import { IssueLink } from './issue-context'
import { useLocale, useText } from './locale'
import { formatDate } from './projects'
import { reportText } from './report-text'
import { Dialog, More, Problem } from './ui'
import { useSite } from './work-context'

export interface ChartSelection {
  segment: string
  label: string
}
export function useSnapshotExpiry(until?: string) {
  const [expired, expire] = useState<string>()
  useEffect(() => {
    if (!until) return
    const timer = window.setTimeout(() => expire(until), Math.max(0, Date.parse(until) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [until])
  return !!until && expired === until
}
export function useElapsed() {
  const { locale } = useLocale()
  const t = useText(analyticsText)
  return (seconds: number | null) => {
    if (seconds === null) return '—'
    if (seconds < 60)
      return seconds.toLocaleString(locale, { maximumFractionDigits: 2 }) + ' ' + t('shortSec')
    const sec = Math.round(seconds)
    return [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
      .map((n, i) =>
        n ? n.toLocaleString(locale) + ' ' + t((['shortHours', 'shortMin', 'shortSec'] as const)[i]!) : '',
      )
      .filter(Boolean)
      .join(' ')
  }
}
interface DetailProps {
  data: ReportResponse
  segment: string
  refresh: () => void
  open?: () => void
}
export function SnapshotIssues({ data, segment, refresh, open }: DetailProps) {
  const { key, api } = useSite()
  const { locale } = useLocale()
  const t = useText(analyticsText)
  const labels = useText(reportText)
  const elapsed = useElapsed()
  const expired = useSnapshotExpiry(data.expires_at)
  const path = '/reports/runs/' + data.run_id + '/items?segment=' + encodeURIComponent(segment)
  const rows = useInfiniteQuery({
    queryKey: [...key, path],
    gcTime: 0,
    staleTime: 0,
    enabled: !expired,
    queryFn: ({ signal, pageParam }) =>
      api.request<Page<IssueRef>>(path + (pageParam ? '&cursor=' + encodeURIComponent(pageParam) : ''), {
        signal,
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : null),
  })
  const details = useMemo(() => {
    const values = new Map<string, { seconds: number; exit_at?: string }>()
    for (const item of data.analysis?.control?.items ?? []) values.set(item.issue_id, item)
    for (const item of data.analysis?.queue?.items ?? [])
      if (item.state === segment) values.set(item.issue_id, item)
    return values
  }, [data, segment])
  if (expired || (rows.isError && failure(rows.error).status === 410))
    return (
      <div role="alert">
        {labels('expired')}{' '}
        <button className="button" type="button" onClick={refresh}>
          {labels('reset')}
        </button>
      </div>
    )
  if (rows.isError)
    return [403, 404].includes(failure(rows.error).status ?? 0) ? (
      <p>{t('neutral')}</p>
    ) : (
      <Problem reason={rows.error} retry={() => void rows.refetch()} />
    )
  if (rows.isPending) return <Loading />
  const items = rows.data.pages.flatMap((p) => p.data)
  if (!items.length) return <p className="small muted">{t('noneFound')}</p>
  return (
    <div className="snapshot-issues">
      <table>
        <thead>
          <tr>
            <th scope="col">{t('issue')}</th>
            {details.size > 0 && <th scope="col">{t(segment === 'CONTROL' ? 'elapsed' : 'period')}</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((i) => {
            const detail = details.get(i.id)
            return (
              <tr key={i.id}>
                <th scope="row">
                  <IssueLink issueKey={i.key} onClick={open}>
                    <strong>{i.key}</strong> · {i.summary}
                  </IssueLink>
                  {detail?.exit_at && (
                    <div className="small muted">
                      {t('exit')} · {formatDate(detail.exit_at, locale, data.timezone, true)}
                    </div>
                  )}
                </th>
                {details.size > 0 && <td>{detail ? elapsed(detail.seconds) : '—'}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
      <More list={rows} />
    </div>
  )
}
export function SegmentDrawer({
  data,
  selection,
  close,
  refresh,
  open,
}: {
  data: ReportResponse
  selection: ChartSelection
  close: () => void
  refresh: () => void
  open?: () => void
}) {
  const { locale } = useLocale()
  const t = useText(analyticsText)
  const labels = useText(reportText)
  return (
    <Dialog
      size="drawer"
      className="analytics-drawer"
      title={selection.label || t('segment')}
      onClose={close}
    >
      <p className="small muted">
        {labels('asOf')} {formatDate(data.as_of, locale, data.timezone, true)} · {data.timezone}
      </p>
      <SnapshotIssues
        data={data}
        segment={selection.segment}
        refresh={() => {
          close()
          refresh()
        }}
        open={() => {
          close()
          open?.()
        }}
      />
    </Dialog>
  )
}
