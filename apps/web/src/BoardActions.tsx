import {
  ArrowDownUp,
  CalendarRange,
  ArrowDown,
  ArrowUp,
  ArrowDownToLine,
  Archive,
  LayoutDashboard,
  Timer,
} from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import type { BoardLayout } from '../../../packages/contracts/src/boards.js'
import type { BoardCard } from './read-models'
import { SplitButton } from './IssueDerivatives'
import { issueText } from './issue-text'
import { boardText } from './board-text'
import { useLocale, useText } from './locale'
import { useCommand, useInvalidate } from './work-context'
import { failure } from './identity'
import { durationValue, secondsText } from './issue-model'
import { Cancel, Dialog, Submit, Problem, requireConfirmation } from './ui'

export interface CardActions {
  layout: BoardLayout
  split?: { id: string; version: number; canPlan: boolean }
  grouping: BoardLayout['swimlanes'] | 'VERSION'
  backlog: boolean
  rankable: boolean
  editable: boolean
  place?: (issue: BoardCard) => void
  busy: boolean
  rank: (issue: string, before: string | null, backlog: boolean) => void
}
export const BoardActions = createContext<CardActions | null>(null)
export function useCardActions() {
  return useContext(BoardActions)!
}

function Estimate({ issue, close }: { issue: BoardCard; close: () => void }) {
  const t = useText(boardText)
  const task = useText(issueText)
  const { locale } = useLocale()
  const [initial] = useState(issue)
  const [points, setPoints] = useState(initial.points?.toString() ?? '')
  const [time, setTime] = useState(secondsText(initial.original_seconds, locale))
  const [remaining, setRemaining] = useState(secondsText(initial.remaining_seconds, locale))
  const invalidate = useInvalidate()
  const refresh = () => invalidate('/issues/', '/boards/', '/projects/', '/home', '/search')
  const save = useCommand(async () => {
    await refresh()
    close()
  })
  const stale = initial.version !== issue.version || failure(save.error).status === 412
  const body = {
    points: points.trim() ? Number(points.replace(',', '.')) : null,
    original_seconds: durationValue(time),
    remaining_seconds: durationValue(remaining),
  }
  const bad =
    (body.points !== null &&
      (!Number.isFinite(body.points) ||
        body.points < 0 ||
        body.points > 9999999999.99 ||
        Number(body.points.toFixed(2)) !== body.points)) ||
    Number.isNaN(body.original_seconds) ||
    Number.isNaN(body.remaining_seconds)
  function submit() {
    if (bad || save.isPending) return
    const changed = Object.fromEntries(
      Object.entries(body).filter(([key, value]) => value !== initial[key as keyof typeof body]),
    )
    if (!Object.keys(changed).length) {
      close()
      return
    }
    save.mutate(
      { path: '/issues/' + issue.id, options: { method: 'PATCH', version: issue.version, body: changed } },
      { onError: () => void refresh() },
    )
  }
  return (
    <Dialog title={t('estimate') + ' · ' + issue.key} size="small" busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDownCapture={stale ? requireConfirmation : undefined}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {stale && (
          <div className="note" role="alert">
            {t('staleEstimate')}
            <br />
            {t('history')} · {issue.points ?? '—'} / {secondsText(issue.original_seconds, locale) || '—'} /{' '}
            {secondsText(issue.remaining_seconds, locale) || '—'}
          </div>
        )}
        <label className="field">
          {task('points')}
          <input
            className="control"
            data-focus
            inputMode="decimal"
            value={points}
            onChange={(e) => setPoints(e.target.value)}
          />
        </label>
        <label className="field">
          {task('original_seconds')}
          <input className="control" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        <label className="field">
          {task('remaining_seconds')}
          <input className="control" value={remaining} onChange={(e) => setRemaining(e.target.value)} />
        </label>
        <p className="muted">{task('durationHint')}</p>
        {bad && (
          <p className="error" role="alert">
            {t('invalid')}
          </p>
        )}
        {save.isError && !stale && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={bad}>
            {t('update')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export function Order({ issue, items }: { issue: BoardCard; items: BoardCard[] }) {
  const t = useText(boardText)
  const { rankable, editable, layout, backlog, rank, busy, place, split } = useCardActions()
  const [edit, setEdit] = useState<'order' | 'estimate' | null>(null)
  const index = items.findIndex((item) => item.id === issue.id)
  function move(before: string | null, next = backlog) {
    setEdit(null)
    rank(issue.id, before, next)
  }
  const canPlace = place && issue.type.level === 0
  if (!rankable && !(editable && backlog) && !canPlace) return null
  return (
    <div
      className="board-card-actions"
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
    >
      {canPlace && (
        <button
          type="button"
          className="icon-button"
          disabled={busy}
          title={t('sprint')}
          aria-label={t('sprint') + ' · ' + issue.key}
          onClick={() => place(issue)}
        >
          <CalendarRange size={16} />
        </button>
      )}
      {backlog && editable && split && issue.type.level === 0 && <SplitButton issue={issue} board={split} />}
      {backlog && editable && (
        <button
          type="button"
          className="icon-button"
          title={t('estimate')}
          aria-label={t('estimate') + ' · ' + issue.key}
          onClick={() => setEdit('estimate')}
        >
          <Timer size={16} />
        </button>
      )}
      {rankable && (
        <button
          type="button"
          className="icon-button"
          disabled={busy}
          title={t('order')}
          aria-label={t('order') + ' · ' + issue.key}
          onClick={() => setEdit('order')}
        >
          <ArrowDownUp size={16} />
        </button>
      )}
      {edit === 'estimate' && editable && <Estimate issue={issue} close={() => setEdit(null)} />}
      {edit === 'order' && rankable && (
        <Dialog title={t('order') + ' · ' + issue.key} size="small" onClose={() => setEdit(null)}>
          <div className="board-moves">
            <button
              type="button"
              className="button"
              disabled={index <= 0}
              onClick={() => move(items[index - 1]!.id)}
            >
              <ArrowUp size={16} />
              {t('up')}
            </button>
            <button
              type="button"
              className="button"
              disabled={index >= items.length - 1}
              onClick={() => move(items[index + 2]?.id ?? null)}
            >
              <ArrowDown size={16} />
              {t('down')}
            </button>
            <button type="button" className="button" onClick={() => move(null)}>
              <ArrowDownToLine size={16} />
              {t('last')}
            </button>
            {layout.backlog && (
              <button className="button primary" type="button" onClick={() => move(null, !backlog)}>
                {backlog ? <LayoutDashboard size={16} /> : <Archive size={16} />}
                {t(backlog ? 'take' : 'queue')}
              </button>
            )}
          </div>
        </Dialog>
      )}
    </div>
  )
}
