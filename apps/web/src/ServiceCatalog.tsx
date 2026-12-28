import { ordinaryStatus } from '../../../packages/contracts/src/ops-options.js'
import { Copy, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { ServicePortal, ServiceType, ServiceTypeInput } from '../../../packages/contracts/src/service.js'
import type { FormInfo } from '../../../packages/contracts/src/forms.js'
import { common, useText } from './locale'
import { useCatalogLabel, useProject, useProjects } from './project-context'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { FeatureGate } from './features'
import { Loading } from './frame'
import { Dialog, Cancel, Submit, Problem, More } from './ui'
import { InputField, SelectField, CheckField } from './service-common'
import { serviceText } from './service-text'
import { settingsText } from './portal-settings-text'
import { projectRoute } from './projects'
import { failure } from './identity'

function TypeEditor({
  portal,
  type,
  close,
}: {
  portal: ServicePortal
  type?: ServiceType
  close: () => void
}) {
  const t = useText(settingsText)
  const base = useText(common)
  const label = useCatalogLabel()
  const { notify, path } = useSite()
  const refresh = useInvalidate()
  const index = useProjects()
  const targets = Array.from(new Set([portal.project_id, ...portal.routes.map((route) => route.project_id)]))
  const [projectId, setProjectId] = useState(type?.project_id ?? portal.project_id)
  const [name, setName] = useState(type?.name ?? '')
  const [revision, setRevision] = useState(type?.stale ? '' : (type?.form_revision_id ?? ''))
  const [enabled, setEnabled] = useState(type?.enabled ?? true)
  const [names, setNames] = useState<Record<string, string>>(type?.status_map ?? {})
  const project = useProject(projectId)
  const forms = usePages<FormInfo>('/projects/' + projectId + '/forms?limit=100')
  const published = forms.items.filter(
    (form) => form.published_mode === 'MEMBERS' && form.current_revision_id,
  )
  const selected = published.find((form) => form.current_revision_id === revision)
  const states = project.data?.statuses.filter(ordinaryStatus) ?? []
  const statusMap = Object.fromEntries(
    states.map((status) => [
      status.id,
      (names[status.id] ?? (portal.locale === 'ru' ? status.name : status.name_en || status.name)).trim(),
    ]),
  )
  const valid =
    !!name.trim() &&
    !!selected &&
    states.length > 0 &&
    Object.values(statusMap).every(Boolean) &&
    forms.isSuccess &&
    project.isSuccess
  const save = useCommand(async () => {
    await refresh('/service/projects/', '/service/requests', '/service/queues')
    close()
    notify(t('typeSaved'))
  })
  return (
    <Dialog size="wide" title={t(type ? 'editType' : 'newType')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid || save.isPending) return
          const body: ServiceTypeInput = {
            name: name.trim(),
            enabled,
            form_revision_id: revision,
            project_id: projectId,
            status_map: statusMap,
          }
          save.mutate({
            path: type ? '/service/types/' + type.id : '/service/portals/' + portal.id + '/types',
            options: { method: type ? 'PUT' : 'POST', version: type?.version, body },
          })
        }}
      >
        <div className="grid-pair">
          <InputField label={t('typeName')} value={name} onChange={setName} maxLength={120} required focus />
          <SelectField
            label={t('target')}
            value={projectId}
            disabled={!!type}
            onChange={(value) => {
              setProjectId(value)
              setRevision('')
              setNames({})
            }}
          >
            {targets.map((id) => (
              <option key={id} value={id}>
                {index.items.find((p) => p.id === id)?.name ??
                  (project.data?.id === id ? project.data.name : t('unknown'))}
              </option>
            ))}
          </SelectField>
        </div>
        {type?.stale && <p className="note warning">{t('stale')}</p>}
        {forms.isError ? (
          <Problem reason={forms.error} retry={() => void forms.refetch()} />
        ) : forms.isPending ? (
          <Loading />
        ) : (
          <>
            <SelectField
              label={t('revision')}
              value={revision}
              onChange={setRevision}
              required
              hint={t('formHint')}
            >
              <option value="">{t('none')}</option>
              {published.map((form) => (
                <option key={form.id} value={form.current_revision_id!}>
                  {form.title} · {form.current_revision_id!.slice(0, 8)}
                </option>
              ))}
            </SelectField>
            <More list={forms} />
          </>
        )}
        {project.isError ? (
          <Problem reason={project.error} retry={() => void project.refetch()} />
        ) : project.isPending ? (
          <Loading />
        ) : (
          <>
            <Link to={path(projectRoute(project.data, 'settings'))}>{t('forms')}</Link>
            <fieldset className="svc-group">
              <legend>{t('mapping')}</legend>
              <p className="field-hint">{t('mappingHint')}</p>
              <div className="grid-pair">
                {states.map((status) => (
                  <InputField
                    key={status.id}
                    label={label(status)}
                    value={names[status.id] ?? statusMap[status.id] ?? ''}
                    onChange={(v) => setNames({ ...names, [status.id]: v })}
                    maxLength={120}
                    required
                  />
                ))}
              </div>
            </fieldset>
          </>
        )}
        <CheckField label={t('typeActive')} checked={enabled} onChange={setEnabled} />
        {save.isError &&
          (failure(save.error).code === 'FORM_CHANGED' ? (
            <Problem
              reason={save.error}
              retry={() => {
                setRevision('')
                void forms.refetch()
              }}
            >
              {t('stale')}
            </Problem>
          ) : (
            <Problem reason={save.error} />
          ))}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!valid}>
            {enabled ? t('publish') : base('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function ServiceCatalog({ portal, manage }: { portal: ServicePortal; manage: boolean }) {
  const t = useText(settingsText)
  const { notify, path } = useSite()
  const shared = useText(serviceText)
  const [edit, setEdit] = useState<ServiceType | 'new'>()
  const url = window.location.origin + path('/portal/' + portal.slug)
  return (
    <section className="svc-stack">
      <div className="svc-line">
        <label className="field">
          {t('portalUrl')}
          <input className="control" readOnly value={url} onFocus={(event) => event.target.select()} />
        </label>
        {navigator.clipboard && (
          <button
            type="button"
            className="button"
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => notify(t('copied')),
                () => document.querySelector<HTMLInputElement>('.svc-line input[readonly]')?.select(),
              )
            }
          >
            <Copy size={16} aria-hidden />
            {t('copy')}
          </button>
        )}
      </div>
      <div className="svc-between">
        <h2>{t('types')}</h2>
        {manage && (
          <FeatureGate module="FORMS">
            <button type="button" className="button" onClick={() => setEdit('new')}>
              <Plus size={16} aria-hidden />
              {t('newType')}
            </button>
          </FeatureGate>
        )}
      </div>
      <p className="muted">{t('portalHint')}</p>
      {!portal.services.length && <p>{t('noTypes')}</p>}
      <div className="svc-grid">
        {portal.services.map((type) => (
          <article className="svc-panel svc-stack" key={type.id}>
            <header className="svc-between">
              <h3>{type.name}</h3>
              {manage && (
                <FeatureGate module="FORMS">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('editType') + ' · ' + type.name}
                    title={t('editType')}
                    onClick={() => setEdit(type)}
                  >
                    <Pencil size={16} aria-hidden />
                  </button>
                </FeatureGate>
              )}
            </header>
            <div className="svc-line">
              <span className={'badge ' + (type.enabled ? 'positive' : 'amber')}>
                {shared(type.enabled ? 'enabled' : 'disabled')}
              </span>
              <span className="small muted">
                {t('revision')} · {type.form_revision_id.slice(0, 8)}
              </span>
            </div>
            {type.stale && <p className="note warning">{t('stale')}</p>}
          </article>
        ))}
      </div>
      {manage && edit && (
        <TypeEditor
          portal={portal}
          type={edit === 'new' ? undefined : edit}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  )
}
