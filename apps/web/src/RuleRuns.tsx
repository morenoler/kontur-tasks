import { useQuery } from '@tanstack/react-query'
import { CircleCheck, History, Play, RotateCw, SlidersHorizontal, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Accepted } from '../../../packages/contracts/src/jobs.js'
import type { RuleDetail, RuleRun, RuleStep } from '../../../packages/contracts/src/rules.js'
import type { IssueRef } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { useRefreshIssues } from './issue-context'
import { common, useLocale, useText } from './locale'
import { formatDate } from './projects'
import { kinds } from './rule-model'
import { ruleText } from './rule-text'
import { quickFilter } from './search-model'
import { useSearch } from './search-query'
import { Blank, Cancel, Dialog, More, Problem } from './ui'
import { useCommand, useDebounced, useInvalidate, usePages, useSite } from './work-context'
import './styles/rules.css'

export function PickIssue({ choose, label }: { choose: (row: IssueRef) => void; label: string }) {
  const t = useText(ruleText)
  const [query, change] = useState('')
  const value = query.trim(),
    term = useDebounced(value, 350)
  const searching = !!value && value === term
  const list = useSearch(quickFilter(term), searching, true)
  return (
    <div className="rule-fields">
      <label className="field">
        {label}
        <input
          className="control"
          type="search"
          autoComplete="off"
          data-focus
          value={query}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {value && (!searching || list.isPending) && <Loading />}
      {searching && list.isError && <Problem reason={list.error} retry={() => void list.refetch()} />}
      {searching && list.isSuccess && (
        <div className="peer-results">
          {!list.items.length && !list.hasNextPage && (
            <p className="small muted" role="status">
              {t('noIssue')}
            </p>
          )}
          {list.items.map((item) => (
            <button type="button" className="menu-item" key={item.id} onClick={() => choose(item)}>
              <strong className="issue-key">{item.key}</strong>
              <span>{item.summary}</span>
            </button>
          ))}
          <More list={list} />
        </div>
      )}
    </div>
  )
}
function Steps({ steps }: { steps: RuleStep[] }) {
  const t = useText(ruleText)
  if (!steps.length)
    return (
      <p className="muted small" role="status">
        {t('noActions')}
      </p>
    )
  return (
    <ol className="rule-steps">
      {steps.map((step, i) => {
        const kind = kinds.find((k) => k === step.kind)
        const error = step.state === 'FAILED' || step.state === 'UNKNOWN'
        return (
          <li key={step.node_id + '-' + i}>
            <div className="rule-between">
              <strong>
                {kind ? t(kind) : step.kind} · {step.node_id}
              </strong>
              <span className={'badge ' + (error ? 'amber' : step.state === 'SUCCEEDED' ? 'positive' : '')}>
                {t(step.state)}
              </span>
            </div>
            {step.detail && <span className="small muted">{step.detail}</span>}
          </li>
        )
      })}
    </ol>
  )
}
const pending = (state: RuleRun['state']) => state === 'RUNNING' || state === 'QUEUED'
function RunInfo({ run, show }: { run: RuleRun; show: (id: string) => void }) {
  const t = useText(ruleText),
    base = useText(common)
  const { locale } = useLocale(),
    {
      session: { user },
      notify,
    } = useSite()
  const invalidate = useInvalidate()
  const [confirm, ask] = useState(false)
  const again = useCommand<Accepted>(async ({ job_id }) => {
    await invalidate('/runs/', '/rules/')
    notify(t('runHint'))
    ask(false)
    show(job_id)
  })
  const fmt = (v: string) => formatDate(v, locale, user.timezone, true)
  return (
    <div className="rule-fields">
      <div className="rule-between">
        <span
          className={
            'badge ' + (run.state === 'SUCCEEDED' ? 'positive' : pending(run.state) ? 'blue' : 'amber')
          }
        >
          {run.state === 'SUCCEEDED' ? (
            <CircleCheck size={14} aria-hidden />
          ) : !pending(run.state) ? (
            <TriangleAlert size={14} aria-hidden />
          ) : null}
          {t(run.state)}
        </span>
        <span className="small muted">
          {fmt(run.started_at)} · {t('revision')} {run.revision}
        </span>
      </div>
      {run.scheduled_at && (
        <p className="small">
          {t('schedule')} · {run.missed_from ? fmt(run.missed_from) + ' — ' : ''}
          {fmt(run.scheduled_at)}
        </p>
      )}
      <strong>
        {t('actions')} · {run.actions}
      </strong>
      {run.error_code && <p className="negative">{run.error_code}</p>}
      {pending(run.state) && <Loading />}
      {(!pending(run.state) || run.steps.length > 0) && <Steps steps={run.steps} />}
      {run.state === 'FAILED' && !confirm && (
        <button type="button" className="button" onClick={() => ask(true)}>
          <RotateCw size={15} aria-hidden />
          {t('retry')}
        </button>
      )}
      {run.state === 'FAILED' && confirm && (
        <div className="rule-fields">
          <p>{t('retryHint')}</p>
          {again.isError && <Problem reason={again.error} />}
          <div className="rule-buttons">
            <button type="button" className="button" disabled={again.isPending} onClick={() => ask(false)}>
              {base('cancel')}
            </button>
            <button
              type="button"
              className="button primary"
              disabled={again.isPending}
              onClick={() =>
                again.mutate({
                  path: '/runs/' + run.id + '/retry',
                  options: { method: 'POST', version: run.version, body: {} },
                })
              }
            >
              {t('retry')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
function Follow({ id, show }: { id: string; show: (id: string) => void }) {
  const { api, key } = useSite(),
    refresh = useRefreshIssues()
  const path = '/runs/' + id
  const once = useRef(false)
  const item = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<RuleRun>(path, { signal }),
    refetchInterval: (query) => (query.state.data && pending(query.state.data.state) ? 1800 : false),
  })
  useEffect(() => {
    if (item.data && !pending(item.data.state) && !once.current) {
      once.current = true
      void refresh()
    }
  }, [item.data, refresh])
  return item.isPending ? (
    <Loading />
  ) : item.isError ? (
    <Problem reason={item.error} retry={() => void item.refetch()} />
  ) : (
    <RunInfo run={item.data} show={show} />
  )
}
type Action = 'history' | 'startRule' | 'preview'
export function RuleRuns({
  rule,
  action,
  issue,
  close,
}: {
  rule: RuleDetail
  action: Action
  issue?: IssueRef
  close: () => void
}) {
  const t = useText(ruleText),
    base = useText(common)
  const {
      notify,
      session: { user },
    } = useSite(),
    { locale } = useLocale()
  const [chosen, pick] = useState(issue)
  const [run, show] = useState<string>()
  const invalidate = useInvalidate()
  const list = usePages<RuleRun>(
    '/rules/' + rule.id + '/runs?limit=20',
    !run && action === 'history',
    (items) => (items.some((item) => pending(item.state)) ? 3000 : false),
  )
  const simulation = action === 'preview'
  const send = useCommand<Accepted | { steps: RuleStep[] }>(async (result) => {
    if ('job_id' in result) {
      notify(t('runHint'))
      show(result.job_id)
      await invalidate('/rules/', '/runs/')
    }
  })
  const results = send.data && 'steps' in send.data ? send.data.steps : null
  return (
    <Dialog size="wide" title={t(action) + ' · ' + rule.name} onClose={close} busy={send.isPending}>
      <div className="dialog-form">
        {run ? (
          <Follow
            key={run}
            id={run}
            show={(id) => {
              show(id)
            }}
          />
        ) : action === 'history' ? (
          <>
            {list.isPending ? (
              <Loading />
            ) : list.isError ? (
              <Problem reason={list.error} retry={() => void list.refetch()} />
            ) : !list.items.length ? (
              <Blank title={t('emptyHistory')} icon={History} />
            ) : (
              list.items.map((item) => (
                <button type="button" className="rule-summary" key={item.id} onClick={() => show(item.id)}>
                  <strong>{formatDate(item.started_at, locale, user.timezone, true)}</strong>
                  <span>
                    {t('revision')} {item.revision}
                  </span>
                  <span>
                    {t('actions')} · {item.actions}
                  </span>
                  <span className={'badge ' + (item.state === 'SUCCEEDED' ? 'positive' : '')}>
                    {t(item.state)}
                  </span>
                </button>
              ))
            )}
            <More list={list} />
          </>
        ) : (
          <>
            <p>{t(simulation ? 'simulateHint' : 'confirmStart')}</p>
            {chosen ? (
              <div className="rule-between">
                <span>
                  <strong>{chosen.key}</strong> · {chosen.summary}
                </span>
                {!issue && (
                  <button
                    type="button"
                    className="text-action"
                    disabled={send.isPending}
                    onClick={() => {
                      pick(undefined)
                      send.reset()
                    }}
                  >
                    {t('changeIssue')}
                  </button>
                )}
              </div>
            ) : (
              <PickIssue label={t('chooseIssue')} choose={pick} />
            )}
            {results && <Steps steps={results} />}
            {send.isError && <Problem reason={send.error} />}
          </>
        )}
        <footer className="dialog-actions">
          {run && action === 'history' && (
            <button type="button" className="button" onClick={() => show(undefined)}>
              {base('back')}
            </button>
          )}
          {run || action === 'history' ? (
            <button type="button" className="button" onClick={close}>
              {base('close')}
            </button>
          ) : (
            <>
              <Cancel onClick={close} disabled={send.isPending} />
              <button
                type="button"
                className="button primary"
                disabled={!chosen || send.isPending}
                onClick={() =>
                  chosen &&
                  send.mutate({
                    path: '/rules/' + rule.id + (simulation ? '/simulate' : '/runs'),
                    options: { method: 'POST', body: { issue_id: chosen.id } },
                  })
                }
              >
                {simulation ? <SlidersHorizontal size={15} aria-hidden /> : <Play size={15} aria-hidden />}
                {t(action)}
              </button>
            </>
          )}
        </footer>
      </div>
    </Dialog>
  )
}
export function ManualRules({ projectId, issue }: { projectId: string; issue: IssueRef }) {
  const t = useText(ruleText)
  const [open, display] = useState(false)
  const [rule, select] = useState<RuleDetail>()
  const list = usePages<RuleDetail>('/rules?project_id=' + projectId + '&limit=50', open)
  const available = list.items.filter((row) => row.state === 'ENABLED' && row.trigger.event === 'manual')
  return (
    <>
      <button type="button" className="button compact" onClick={() => display(true)}>
        <Play size={14} aria-hidden />
        {t('startRule')}
      </button>
      {open && (
        <Dialog title={t('startRule') + ' · ' + issue.key} onClose={() => display(false)}>
          <div className="rule-fields">
            {list.isPending ? (
              <Loading />
            ) : list.isError ? (
              <Problem reason={list.error} retry={() => void list.refetch()} />
            ) : available.length ? (
              available.map((row) => (
                <button
                  type="button"
                  key={row.id}
                  className="rule-choice"
                  onClick={() => {
                    display(false)
                    select(row)
                  }}
                >
                  {row.name}
                </button>
              ))
            ) : (
              !list.hasNextPage && <Blank title={t('notFound')} />
            )}
            <More list={list} />
          </div>
        </Dialog>
      )}
      {rule && <RuleRuns issue={issue} rule={rule} action="startRule" close={() => select(undefined)} />}
    </>
  )
}
