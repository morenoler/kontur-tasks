import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Check, PencilLine, Plus, RefreshCw, X } from 'lucide-react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { OpsService } from '../../../packages/contracts/src/ops-services.js'
import type { OpsChange, ChangeHistory, ChangeSummary } from '../../../packages/contracts/src/ops-changes.js'
import { changeStates } from '../../../packages/contracts/src/ops-change-options.js'
import { useText } from './locale'
import { useInvalidate, usePages, useCommand, useSite } from './work-context'
import { useServiceQuery, SelectField } from './service-common'
import { Loading } from './frame'
import { Dialog, Blank, Problem, More } from './ui'
import { IssueLink } from './issue-context'
import { OpsChangeEditor } from './OpsChangeEditor'
import { ChangeGateForm, RunResult, ChangeError, useChangeTime } from './OpsChangeExecution'
import { opsText } from './ops-text'
import { changeText } from './ops-change-text'
import './styles/ops-changes.css'

type Props = { project: ProjectDetail; service: OpsService }
type Details = { item: OpsChange; saved: (value: OpsChange) => Promise<void> }

function Stage({ item }: { item: ChangeSummary }) {
  const t = useText(changeText)
  const tone = item.state === 'VERIFIED' || item.state === 'RESERVED' ? 'positive' : 'amber'
  return (
    <div className="svc-line">
      <span className={'badge ' + tone}>{t(item.state)}</span>
      <span className="small">
        {t('approvals')} {item.approvals}/{item.required}
      </span>
      {item.can_vote && <strong className="small">{t('vote')}</strong>}
    </div>
  )
}

function Parameters({ item }: { item: ChangeHistory | OpsChange }) {
  const t = useText(changeText),
    time = useChangeTime(),
    { session } = useSite()
  return (
    <>
      <dl className="ops-change-fields">
        <div>
          <dt>{t('risk')}</dt>
          <dd>{t(item.risk)}</dd>
        </div>
        <div>
          <dt>{t('environment')}</dt>
          <dd>{item.environment}</dd>
        </div>
        <div>
          <dt>{t('artifact')}</dt>
          <dd>{item.artifact_ref}</dd>
        </div>
        <div>
          <dt>
            {t('window')} · {session.user.timezone}
          </dt>
          <dd>
            {time(item.start_at)} — {time(item.end_at)}
          </dd>
        </div>
        <div>
          <dt>{t('checkPlan')}</dt>
          <dd className="svc-text">{item.verification_plan}</dd>
        </div>
        <div>
          <dt>{t('rollbackPlan')}</dt>
          <dd className="svc-text">{item.rollback_plan}</dd>
        </div>
      </dl>
      <ol className="ops-change-votes">
        {item.voters.map((voter) => (
          <li key={voter.user_id}>
            <div className="svc-line">
              <strong>{voter.name}</strong>
              <span className={'badge ' + (voter.decision === 'APPROVE' ? 'positive' : 'amber')}>
                {t(voter.decision ?? 'waiting')}
              </span>
              {voter.voted_at && (
                <time className="muted small" dateTime={voter.voted_at}>
                  {time(voter.voted_at)}
                </time>
              )}
            </div>
            {voter.comment && <p className="svc-text">{voter.comment}</p>}
          </li>
        ))}
      </ol>
    </>
  )
}

function Decision({ item, saved }: Details) {
  const t = useText(changeText)
  const [comment, edit] = useState('')
  const vote = useCommand<OpsChange>(saved)
  function send(action: 'approve' | 'reject') {
    if (vote.isPending) return
    vote.mutate({
      path: '/ops/changes/' + item.id + '/' + action,
      options: {
        method: 'POST',
        version: item.version,
        body: comment.trim() ? { comment: comment.trim() } : {},
      },
    })
  }
  return (
    <section className="svc-group svc-stack">
      <h3>{t('vote')}</h3>
      <label className="field">
        {t('voteComment')}
        <textarea
          className="control"
          maxLength={2000}
          rows={2}
          value={comment}
          onChange={(event) => edit(event.target.value)}
          disabled={vote.isPending}
        />
      </label>
      {vote.isError && <ChangeError reason={vote.error} />}
      <div className="svc-actions">
        <button
          type="button"
          className="button primary"
          onClick={() => send('approve')}
          disabled={vote.isPending}
        >
          <Check size={16} aria-hidden />
          {t('approve')}
        </button>
        <button type="button" className="button" onClick={() => send('reject')} disabled={vote.isPending}>
          <X size={16} aria-hidden />
          {t('reject')}
        </button>
      </div>
    </section>
  )
}

function History({ item }: { item: OpsChange }) {
  const t = useText(changeText),
    time = useChangeTime()
  const [expanded, expand] = useState(false)
  const history = usePages<ChangeHistory>('/ops/changes/' + item.id + '/history?limit=10', expanded)
  return (
    <details className="ops-change-history" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>{t('timeline')}</summary>
      {expanded &&
        (history.isError ? (
          <Problem reason={history.error} retry={() => void history.refetch()} />
        ) : history.isPending ? (
          <Loading />
        ) : (
          <>
            {history.items.map((row) => (
              <details key={row.round}>
                <summary>
                  {t('round')} {row.round} · {time(row.created_at)} · {row.environment} · {row.artifact_ref}
                </summary>
                <Parameters item={row} />
              </details>
            ))}
            <More list={history} />
          </>
        ))}
    </details>
  )
}

function ChangeDetails({ item, saved, edit, service }: { edit: () => void; service: OpsService } & Details) {
  const t = useText(changeText),
    ops = useText(opsText),
    time = useChangeTime()
  return (
    <section className="dialog-form svc-form ops-change-sheet">
      <div className="svc-line svc-between">
        <Stage item={item} />
        {item.can_edit && (
          <button type="button" className="button" onClick={edit}>
            <PencilLine size={16} aria-hidden />
            {t('edit')}
          </button>
        )}
      </div>
      <div className="svc-line small">
        <IssueLink issueKey={item.key}>{item.key}</IssueLink>
        <span>
          {ops('service')} · {service.name}
        </span>
        <span>
          {t('author')} · {item.author.name}
        </span>
        <span>
          {t('round')} {item.round}
        </span>
      </div>
      <Parameters item={item} />
      {item.can_vote && <Decision item={item} saved={saved} />}
      {item.can_execute && item.state === 'RESERVED' && <ChangeGateForm item={item} saved={saved} />}
      {item.run_id && (
        <dl className="ops-change-fields">
          <div>
            <dt>{t('run')}</dt>
            <dd>{item.run_id}</dd>
          </div>
          {item.started_at && (
            <div>
              <dt>{t('started')}</dt>
              <dd>{time(item.started_at)}</dd>
            </div>
          )}
          {item.finished_at && (
            <div>
              <dt>{t('finished')}</dt>
              <dd>{time(item.finished_at)}</dd>
            </div>
          )}
          {item.result && (
            <div>
              <dt>{t('result')}</dt>
              <dd className="svc-text">{item.result}</dd>
            </div>
          )}
        </dl>
      )}
      {item.can_execute && item.state === 'RUNNING' && <RunResult item={item} saved={saved} />}
      <History item={item} />
    </section>
  )
}

export default function OpsChanges({ project, service }: Props) {
  const t = useText(changeText),
    ops = useText(opsText),
    time = useChangeTime(),
    refresh = useInvalidate()
  const [params, update] = useSearchParams()
  const id = params.get('change')
  const [editor, edit] = useState<'new' | OpsChange>()
  const [stage, filter] = useState('')
  const rows = usePages<ChangeSummary>(
    '/ops/changes?service_id=' + service.id + '&limit=25' + (stage ? '&state=' + stage : ''),
    true,
    () => 30000,
  )
  const details = useServiceQuery<OpsChange>('/ops/changes/' + encodeURIComponent(id ?? ''), !!id, 30000)
  const item =
    details.data?.service_id === service.id && details.data.project_id === project.id && !details.isError
      ? details.data
      : null
  const editing = editor === 'new' || (editor && editor.id === id && editor.service_id === service.id)
  function open(row?: ChangeSummary) {
    const search = new URLSearchParams(params)
    search.set('tab', 'changes')
    if (row) {
      search.set('service', row.service_id)
      search.set('change', row.id)
    } else search.delete('change')
    update(search, { replace: !!id })
  }
  async function saved(result: OpsChange) {
    await refresh('/ops/changes', '/issues', '/notifications')
    edit(undefined)
    open(result)
  }
  return (
    <div className="svc-stack ops-changes">
      <div className="svc-line svc-between">
        <h2>{ops('changes')}</h2>
        <div className="svc-actions">
          <button
            type="button"
            className="button"
            disabled={rows.isFetching}
            onClick={() => void rows.refetch()}
          >
            <RefreshCw size={16} aria-hidden />
            {ops('refresh')}
          </button>
          {service.can_respond && (
            <button type="button" className="button primary" onClick={() => edit('new')}>
              <Plus size={16} aria-hidden />
              {t('new')}
            </button>
          )}
        </div>
      </div>
      <SelectField label={t('state')} value={stage} onChange={filter}>
        <option value="">{t('all')}</option>
        {changeStates.map((state) => (
          <option key={state} value={state}>
            {t(state)}
          </option>
        ))}
      </SelectField>
      {rows.isError ? (
        <Problem reason={rows.error} retry={() => void rows.refetch()} />
      ) : rows.isPending ? (
        <Loading />
      ) : !rows.items.length ? (
        <Blank title={t('empty')} />
      ) : (
        <>
          {rows.items.map((row) => (
            <article key={row.id} className="ops-change-card">
              <div>
                <button type="button" className="ops-change-title" onClick={() => open(row)}>
                  {row.key} · {row.summary}
                </button>
                <p className="small">
                  {row.environment} · {row.artifact_ref} · {t('risk')} · {t(row.risk)}
                </p>
                <p className="small muted">
                  {time(row.start_at)} — {time(row.end_at)}
                </p>
              </div>
              <Stage item={row} />
            </article>
          ))}
          <More list={rows} />
        </>
      )}
      {editing ? (
        <OpsChangeEditor
          service={service}
          original={editor === 'new' ? undefined : editor}
          close={() => edit(undefined)}
          saved={saved}
        />
      ) : id ? (
        <Dialog
          size="wide"
          title={item ? item.key + ' · ' + item.summary : ops('changes')}
          onClose={() => open()}
        >
          {details.isPending ? (
            <Loading />
          ) : item ? (
            <ChangeDetails
              key={item.id + '-' + item.version}
              item={item}
              service={service}
              saved={saved}
              edit={() => edit(item)}
            />
          ) : (
            <Problem reason={details.error ?? { code: 'NOT_FOUND', status: 404 }} />
          )}
        </Dialog>
      ) : null}
    </div>
  )
}
