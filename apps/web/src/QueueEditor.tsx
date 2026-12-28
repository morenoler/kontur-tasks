import { ArrowDown, ArrowUp } from 'lucide-react'
import { useState } from 'react'
import type { QueueInput, ServiceQueue, QueueColumn } from '../../../packages/contracts/src/service-queues.js'
import { queueColumns, slaMetrics, slaStates } from '../../../packages/contracts/src/service-queue-options.js'
import { useCommand, useInvalidate } from './work-context'
import { common, useText } from './locale'
import { Dialog, Cancel, Submit, Problem, requireConfirmation } from './ui'
import { CheckField, InputField, NumberField, SelectField, toggled } from './service-common'
import { queueText } from './queue-text'
import { queueDescendants, queueTree, slaFilter } from './queue-model'

function QueueColumns({
  columns,
  update,
}: {
  columns: QueueColumn[]
  update: (columns: QueueColumn[]) => void
}) {
  const t = useText(queueText)
  function move(index: number, to: number) {
    const next = columns.slice()
    next.splice(to, 0, ...next.splice(index, 1))
    update(next)
  }
  return (
    <fieldset className="svc-group">
      <legend>{t('columns')}</legend>
      <div className="svc-checks">
        {queueColumns.map((column) => (
          <CheckField
            key={column}
            label={t(column)}
            checked={columns.includes(column)}
            onChange={() => update(toggled(columns, column))}
          />
        ))}
      </div>
      <ol className="svc-column-order">
        {columns.map((column, i) => (
          <li key={column}>
            <span>{t(column)}</span>
            <button
              className="icon-button"
              disabled={i === 0}
              type="button"
              onClick={() => move(i, i - 1)}
              aria-label={t('up') + ' · ' + t(column)}
            >
              <ArrowUp aria-hidden size={16} />
            </button>
            <button
              className="icon-button"
              disabled={i === columns.length - 1}
              type="button"
              onClick={() => move(i, i + 1)}
              aria-label={t('down') + ' · ' + t(column)}
            >
              <ArrowDown aria-hidden size={16} />
            </button>
          </li>
        ))}
      </ol>
    </fieldset>
  )
}

type Props = {
  projectId: string
  queues: ServiceQueue[]
  queue?: ServiceQueue
  close: () => void
  select: (id: string) => void
}
type Filter = NonNullable<QueueInput['sla']>
export function QueueEditor({ projectId, queues, queue, close, select }: Props) {
  const t = useText(queueText)
  const base = useText(common)
  const refresh = useInvalidate()
  const [name, setName] = useState(queue?.name ?? '')
  const [parent, setParent] = useState(queue?.parent_id ?? '')
  const [position, setPosition] = useState(queue?.position ?? queues.length)
  const [jql, setJql] = useState(queue?.jql ?? '')
  const [metric, setMetric] = useState<Filter['metric'] | ''>(queue?.sla?.metric ?? '')
  const [state, setState] = useState<Filter['state'] | ''>(queue?.sla?.state ?? '')
  const [min, setMin] = useState(String(queue?.sla?.remaining_min ?? ''))
  const [max, setMax] = useState(String(queue?.sla?.remaining_max ?? ''))
  const [columns, setColumns] = useState<QueueColumn[]>(
    queue?.columns ?? ['key', 'summary', 'status', 'assignee', 'FIRST_RESPONSE', 'RESOLUTION'],
  )
  const fixed = queue?.is_default === true
  const forbidden = queue ? queueDescendants(queues, queue.id) : new Set()
  const sla = slaFilter(metric, state, min, max)
  const save = useCommand<ServiceQueue>(async (row) => {
    await refresh('/service/queues')
    close()
    select(row.id)
  })
  const ready = !!name.trim() && sla !== undefined && !!columns.length
  return (
    <Dialog size="wide" title={t(queue ? 'edit' : 'new')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || sla === undefined || save.isPending) return
          const body: QueueInput = {
            project_id: projectId,
            name: name.trim(),
            position,
            parent_id: parent || null,
            jql: jql.trim(),
            columns,
            sla,
          }
          save.mutate({
            path: '/service/queues' + (queue ? '/' + queue.id : ''),
            options: { method: queue ? 'PUT' : 'POST', version: queue?.version, body },
          })
        }}
      >
        <InputField label={t('name')} value={name} onChange={setName} maxLength={160} focus required />
        {fixed && <p className="field-hint">{t('default')}</p>}
        <div className="grid-pair">
          <SelectField label={t('parent')} value={parent} onChange={setParent} disabled={fixed}>
            <option value="">{t('top')}</option>
            {parent && !queues.some((q) => q.id === parent) && (
              <option value={parent} disabled>
                {t('missingOption')}
              </option>
            )}
            {queueTree(queues)
              .filter((row) => !forbidden.has(row.queue.id))
              .map(({ queue: q, level }) => (
                <option key={q.id} value={q.id}>
                  {'↳ '.repeat(Math.min(level, 5)) + q.name}
                </option>
              ))}
          </SelectField>
          <NumberField label={t('position')} value={position} min={0} onChange={setPosition} />
        </div>
        <label className="field">
          {t('jql')}
          <textarea
            className="control"
            disabled={fixed}
            rows={2}
            maxLength={8192}
            spellCheck={false}
            value={jql}
            onChange={(event) => setJql(event.target.value)}
          />
          <span className="field-hint">{t('jqlHint')}</span>
        </label>
        <fieldset className="svc-group" disabled={fixed}>
          <legend>{t('sla')}</legend>
          <div className="grid-pair">
            <SelectField
              label={t('metric')}
              value={metric ?? ''}
              onChange={(v) => setMetric(v as typeof metric)}
            >
              <option value="">{t('any')}</option>
              {slaMetrics.map((item) => (
                <option key={item} value={item}>
                  {t(item)}
                </option>
              ))}
            </SelectField>
            <SelectField label={t('state')} value={state ?? ''} onChange={(v) => setState(v as typeof state)}>
              <option value="">{t('any')}</option>
              {([...slaStates, 'BREACHED'] as const).map((item) => (
                <option key={item} value={item}>
                  {t(item)}
                </option>
              ))}
            </SelectField>
            <InputField label={t('min')} value={min} onChange={setMin} />
            <InputField label={t('max')} value={max} onChange={setMax} />
          </div>
          {sla === undefined ? (
            <p className="field-error" role="alert">
              {t('invalidRange')}
            </p>
          ) : (
            <p className="field-hint">{t('remainingHint')}</p>
          )}
        </fieldset>
        <QueueColumns columns={columns} update={setColumns} />
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready}>
            {base('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function RemoveQueue({
  queue,
  close,
  select,
}: Pick<Props, 'close' | 'select'> & { queue: ServiceQueue }) {
  const t = useText(queueText)
  const base = useText(common)
  const refresh = useInvalidate()
  const remove = useCommand(async () => {
    await refresh('/service/queues')
    close()
    select('')
  })
  return (
    <Dialog title={t('delete')} onClose={close} size="small" busy={remove.isPending}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!remove.isPending && !queue.is_default)
            remove.mutate({
              path: '/service/queues/' + queue.id,
              options: { method: 'DELETE', version: queue.version },
            })
        }}
      >
        <strong>{queue.name}</strong>
        <p>{t('deleteHint')}</p>
        {remove.isError && <Problem reason={remove.error} />}
        <footer className="dialog-actions">
          <Cancel disabled={remove.isPending} onClick={close} />
          <Submit busy={remove.isPending} disabled={queue.is_default} danger>
            {base('delete')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
