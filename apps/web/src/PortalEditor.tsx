import { Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { Team } from '../../../packages/contracts/src/goals.js'
import type { ServicePortal, PortalEdit, NewPortal } from '../../../packages/contracts/src/service.js'
import { useFeature } from './features'
import { useProjects } from './project-context'
import { useSite, useCommand, useRefreshAccess, usePages } from './work-context'
import { common, useLocale, useText } from './locale'
import { Dialog, Cancel, Submit, Problem, More } from './ui'
import {
  InputField,
  CheckField,
  SelectField,
  serviceChannels,
  removed,
  replaced,
  toggled,
} from './service-common'
import { settingsText } from './portal-settings-text'
import { serviceText } from './service-text'
import { queueText } from './queue-text'
import { serviceSlug } from './portal-model'

type Props = {
  project: ProjectDetail
  portal?: ServicePortal
  close: () => void
  select: (id: string) => void
}
export function PortalEditor({ project, portal, close, select }: Props) {
  const t = useText(settingsText)
  const shared = useText(serviceText)
  const channel = useText(queueText)
  const base = useText(common)
  const { locale } = useLocale()
  const { notify, path } = useSite()
  const refresh = useRefreshAccess()
  const index = useProjects()
  const projects = index.items.filter(
    (p) => p.kind === 'SERVICE' && !p.archived_at && p.permissions.includes('project.configure'),
  )
  if (!projects.some((p) => p.id === project.id)) projects.push(project)
  const goals = useFeature('GOALS')
  const teams = usePages<Team>('/teams?limit=100', goals)
  const [slug, setSlug] = useState(portal?.slug ?? '')
  const [draft, setDraft] = useState<PortalEdit>(() =>
    portal
      ? {
          name: portal.name,
          theme: portal.theme,
          locale: portal.locale,
          enabled: portal.enabled,
          assistant: portal.assistant,
          channels: portal.channels,
          team_ids: portal.team_ids,
          routes: portal.routes.filter((r) => r.service_name !== null),
        }
      : {
          name: '',
          theme: '#2454c5',
          locale,
          enabled: true,
          assistant: '',
          channels: ['PORTAL'],
          team_ids: [],
          routes: [],
        },
  )
  function change(patch: Partial<PortalEdit>) {
    setDraft({ ...draft, ...patch })
  }
  function route(index: number, patch: Partial<PortalEdit['routes'][number]>) {
    change({ routes: replaced(draft.routes, index, { ...draft.routes[index]!, ...patch }) })
  }
  const names = draft.routes.map((row) => row.service_name?.trim().toLowerCase())
  const validRoutes = names.every(Boolean) && new Set(names).size === names.length
  const ready = serviceSlug(slug) && !!draft.name.trim() && draft.channels.length && validRoutes
  const save = useCommand<ServicePortal>(async (result) => {
    await refresh()
    select(result.id)
    close()
    notify(t('saved'))
  })
  return (
    <Dialog
      size="wide"
      title={shared(portal ? 'editPortal' : 'createPortal')}
      onClose={close}
      busy={save.isPending}
    >
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending) return
          const body: PortalEdit | NewPortal = portal ? draft : { ...draft, slug, project_id: project.id }
          save.mutate({
            path: portal ? '/service/portals/' + portal.id : '/service/brands',
            options: { method: portal ? 'PUT' : 'POST', version: portal?.version, body },
          })
        }}
      >
        <div className="grid-pair">
          <InputField
            label={t('name')}
            value={draft.name}
            onChange={(name) => change({ name })}
            maxLength={120}
            required
            focus
          />
          <InputField
            label={t('slug')}
            value={slug}
            onChange={(v) => setSlug(v.toLowerCase())}
            hint={serviceSlug(slug) ? path('/portal/' + slug) : t('slugHint')}
            disabled={!!portal}
            required
            maxLength={63}
          />
          <label className="field">
            {t('color')}
            <input
              className="control svc-color"
              type="color"
              value={draft.theme}
              onChange={(event) => change({ theme: event.target.value })}
            />
          </label>
          <SelectField
            label={t('locale')}
            value={draft.locale}
            onChange={(v) => change({ locale: v === 'en' ? 'en' : 'ru' })}
          >
            <option value="ru">{t('ru')}</option>
            <option value="en">{t('en')}</option>
          </SelectField>
        </div>
        <CheckField label={t('active')} checked={draft.enabled} onChange={(enabled) => change({ enabled })} />
        <fieldset className="svc-group">
          <legend>{t('channels')}</legend>
          <div className="svc-checks">
            {serviceChannels.map((c) => (
              <CheckField
                key={c}
                label={channel(c)}
                checked={draft.channels.includes(c)}
                onChange={() => change({ channels: toggled(draft.channels, c) })}
              />
            ))}
          </div>
          {!draft.channels.length ? (
            <p role="alert" className="field-error">
              {t('channelsOff')}
            </p>
          ) : (
            <p className="field-hint">{t('channelsHint')}</p>
          )}
        </fieldset>
        <fieldset className="svc-group">
          <legend>{t('routes')}</legend>
          <p className="field-hint">{t('routeHint')}</p>
          {draft.routes.map((row, i) => (
            <div className="svc-line" key={i}>
              <InputField
                label={t('route')}
                value={row.service_name ?? ''}
                onChange={(service_name) => route(i, { service_name })}
                maxLength={120}
                required
              />
              <SelectField
                label={t('target')}
                value={row.project_id}
                onChange={(project_id) => route(i, { project_id })}
              >
                {!projects.some((p) => p.id === row.project_id) && (
                  <option value={row.project_id} disabled>
                    {t('unknown')}
                  </option>
                )}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.key}
                  </option>
                ))}
              </SelectField>
              <button
                type="button"
                className="icon-button"
                aria-label={t('removeRoute')}
                onClick={() => change({ routes: removed(draft.routes, i) })}
              >
                <Trash2 size={16} aria-hidden />
              </button>
            </div>
          ))}
          <More list={index} />
          {!validRoutes && (
            <p role="alert" className="field-error">
              {t('invalidRoute')}
            </p>
          )}
          <button
            type="button"
            className="button"
            disabled={draft.routes.length >= 99}
            onClick={() =>
              change({ routes: [...draft.routes, { project_id: project.id, service_name: '' }] })
            }
          >
            <Plus size={16} aria-hidden />
            {t('addRoute')}
          </button>
          <p className="small">
            {t('fallback')} · {project.name}
          </p>
        </fieldset>
        {goals && (
          <fieldset className="svc-group">
            <legend>{t('teams')}</legend>
            {teams.isError ? (
              <Problem reason={teams.error} retry={() => void teams.refetch()} />
            ) : (
              <>
                <div className="svc-checks">
                  {teams.items.map((team) => (
                    <CheckField
                      key={team.id}
                      label={team.name}
                      checked={draft.team_ids.includes(team.id)}
                      onChange={() => change({ team_ids: toggled(draft.team_ids, team.id) })}
                    />
                  ))}
                </div>
                <More list={teams} />
              </>
            )}
          </fieldset>
        )}
        <label className="field">
          {t('assistant')}
          <textarea
            className="control"
            rows={2}
            maxLength={2000}
            aria-describedby="portal-assistant-hint"
            value={draft.assistant}
            onChange={(event) => change({ assistant: event.target.value })}
          />
        </label>
        <p className="field-hint" id="portal-assistant-hint">
          {t('assistantHint')}
        </p>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready}>
            {base(portal ? 'save' : 'create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
