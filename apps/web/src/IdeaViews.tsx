import { useState } from 'react'
import { Bookmark, Pencil } from 'lucide-react'
import type { DiscoveryView, DiscoveryViewInput } from '../../../packages/contracts/src/discovery.js'
import {
  ideaOrders,
  ideaStages,
  layouts,
  type IdeaStage,
  type DiscoveryLayout,
} from '../../../packages/contracts/src/discovery-options.js'
import { useText } from './locale'
import { useCommand, usePages } from './work-context'
import { Dialog, Cancel, Submit, More, Problem } from './ui'
import { SelectField, InputField } from './service-common'
import { discoveryText } from './discovery-text'
import { useDiscoveryRefresh, SaveProblem } from './DiscoveryControls'
import { settingsPath } from './discovery-model'

export function IdeaFilters({
  stage,
  ordering,
  setStage,
  setOrder,
  timeline,
}: {
  stage: IdeaStage | null
  ordering: DiscoveryViewInput['ordering']
  setStage: (s: IdeaStage | null) => void
  setOrder: (s: DiscoveryViewInput['ordering']) => void
  timeline: boolean
}) {
  const t = useText(discoveryText)
  return (
    <>
      <SelectField
        label={t('stage')}
        value={stage ?? ''}
        onChange={(value) => setStage(value ? (value as IdeaStage) : null)}
      >
        <option value="">{t('allStages')}</option>
        {ideaStages.map((key) => (
          <option key={key} value={key}>
            {t(key)}
          </option>
        ))}
      </SelectField>
      {!timeline && (
        <SelectField
          label={t('order')}
          value={ordering}
          onChange={(raw) => setOrder(raw as DiscoveryViewInput['ordering'])}
        >
          {ideaOrders.map((value) => (
            <option key={value} value={value}>
              {t(value)}
            </option>
          ))}
        </SelectField>
      )}
    </>
  )
}

type Props = {
  project: string
  apply: (row: DiscoveryView) => void
  removed: (id: string) => void
  selected: string | null
  current: DiscoveryViewInput
  canEdit: boolean
}
function ViewForm({
  initial,
  project,
  close,
  apply,
  active,
  removed,
}: Pick<Props, 'project' | 'apply' | 'removed'> & {
  initial: DiscoveryViewInput
  close: () => void
  active?: DiscoveryView
}) {
  const [draft, change] = useState<DiscoveryViewInput>(initial)
  const t = useText(discoveryText)
  const [deleting, confirm] = useState(false)
  const refresh = useDiscoveryRefresh()
  const save = useCommand<DiscoveryView | undefined>(async (result) => {
    close()
    if (result) apply(result)
    else if (active) removed(active.id)
    await refresh()
  })
  const item = '/discovery/views/' + active?.id
  if (active && deleting) {
    const back = () => {
      save.reset()
      confirm(false)
    }
    return (
      <Dialog title={t('removeView')} onClose={back} busy={save.isPending}>
        <div className="dialog-form svc-form">
          <strong>{active.name}</strong>
          <p>{t('deleteHint')}</p>
          {save.isError && <SaveProblem error={save.error} />}
          <div className="dialog-actions">
            <Cancel onClick={back} disabled={save.isPending} />
            <button
              className="button danger"
              type="button"
              disabled={save.isPending}
              onClick={() =>
                save.mutate({ path: item, options: { method: 'DELETE', version: active.version } })
              }
            >
              {t('deleteNow')}
            </button>
          </div>
        </div>
      </Dialog>
    )
  }
  return (
    <Dialog title={t(active ? 'editView' : 'newView')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onSubmit={(e) => {
          e.preventDefault()
          const body = {
            name: draft.name,
            layout: draft.layout,
            ordering: draft.ordering,
            stage: draft.stage,
          }
          save.mutate(
            active
              ? { path: item, options: { method: 'PUT', body, version: active.version } }
              : { path: settingsPath(project) + '/views', options: { method: 'POST', body } },
          )
        }}
      >
        <p className="small muted">{t('viewHint')}</p>
        <InputField
          focus
          required
          maxLength={120}
          label={t('viewName')}
          value={draft.name}
          onChange={(name) => change({ ...draft, name })}
        />
        <SelectField
          label={t('layout')}
          value={draft.layout}
          onChange={(layout) =>
            change({
              ...draft,
              layout: layout as DiscoveryLayout,
              ordering: layout === 'TIMELINE' ? 'DATE' : draft.ordering,
            })
          }
        >
          {layouts.map((value) => (
            <option key={value} value={value}>
              {t(value)}
            </option>
          ))}
        </SelectField>
        <IdeaFilters
          stage={draft.stage}
          ordering={draft.ordering}
          setOrder={(ordering) => change({ ...draft, ordering })}
          setStage={(stage) => change({ ...draft, stage })}
          timeline={draft.layout === 'TIMELINE'}
        />
        {save.isError && <SaveProblem error={save.error} />}
        <div className="dialog-actions">
          {active && (
            <button
              className="button danger"
              type="button"
              disabled={save.isPending}
              onClick={() => {
                save.reset()
                confirm(true)
              }}
            >
              {t('removeView')}
            </button>
          )}
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!draft.name.trim()}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
export default function IdeaViews({ project, apply, current, canEdit, selected, removed }: Props) {
  const list = usePages<DiscoveryView>(settingsPath(project) + '/views')
  const t = useText(discoveryText)
  const [editor, show] = useState<{ initial: DiscoveryViewInput; active?: DiscoveryView }>()
  if (list.isError) return <Problem reason={list.error} />
  if (!list.items.length && !canEdit) return null
  return (
    <div className="svc-actions idea-shared">
      <span className="small muted">{t('views')}</span>
      {list.items.map((row) => (
        <span key={row.id} className="idea-view">
          <button
            type="button"
            className="button compact"
            aria-pressed={selected === row.id}
            onClick={() => apply(row)}
          >
            {row.name}
          </button>
          {canEdit && (
            <button
              type="button"
              className="icon-button"
              aria-label={t('editView') + ' · ' + row.name}
              onClick={() => show({ initial: row, active: row })}
            >
              <Pencil size={14} aria-hidden />
            </button>
          )}
        </span>
      ))}
      <More list={list} />
      {canEdit && (
        <button type="button" className="button compact plain" onClick={() => show({ initial: current })}>
          <Bookmark size={15} aria-hidden />
          {t('newView')}
        </button>
      )}
      {editor && (
        <ViewForm
          {...editor}
          removed={removed}
          close={() => show(undefined)}
          apply={apply}
          project={project}
        />
      )}
    </div>
  )
}
