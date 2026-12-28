import { useQuery } from '@tanstack/react-query'
import {
  Aperture, Boxes, BriefcaseBusiness, Lightbulb, LifeBuoy, Check, Code2, Compass, Gem, Layers3, LoaderCircle, Orbit, Plus,
  ShoppingBag, Star, type LucideIcon,
} from 'lucide-react'
import { createContext, useCallback, useContext, useState, type FormEvent, type ReactNode } from 'react'
import { useMatch, useNavigate } from 'react-router-dom'
import type { DictionaryEntry, Project, ProjectDetail } from '../../../packages/contracts/src/types.js'
import { failure } from './identity'
import { useLocale, useText } from './locale'
import { toneIndex, canManageTeam } from './organization'
import { compatibleTemplate, dedicatedTemplate, templates, templateKinds } from '../../../packages/contracts/src/templates'
import type { SchemeItem } from '../../../packages/contracts/src/projects.js'
import { useFeature } from './features'
import { commandTarget } from './command-model'
import { projectText } from './project-text'
import { projectKinds, projectRoute, validProjectKey, validProjectName } from './projects'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { Loading } from './frame'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'
import './styles/projects.css'

const marks: readonly LucideIcon[] = [Gem, Boxes, Aperture, Orbit, Compass, Layers3]

export function ProjectMark({ project, size = 'regular' }: {
  project: Pick<Project, 'key' | 'kind'>; size?: 'small' | 'regular' | 'large'
}) {
  const shop = project.key === 'SHOP'
  const color = shop ? 0 : toneIndex(project.key)
  const Icon = shop ? ShoppingBag : marks[color]!
  return <span aria-hidden className={`project-mark project-mark-${size} project-tone-${color}`}>
    <Icon size={size === 'small' ? 14 : size === 'large' ? 24 : 20} />
  </span>
}

export function Favorite({ item, kind }: {
  item: { id: string; favorite: boolean }; kind: 'project' | 'issue' | 'board' | 'filter'
}) {
  const t = useText(projectText)
  const invalidate = useInvalidate()
  const save = useCommand(async () => { await invalidate('/home', '/' + kind + 's') })
  const title = kind === 'board' ? t(item.favorite ? 'unstarBoard' : 'starBoard')
    : kind === 'filter' ? t(item.favorite ? 'unstarFilter' : 'starFilter')
    : t(item.favorite ? 'removeFavorite' : 'addFavorite')
  return <>
    <button className={'icon-button favorite-button' + (item.favorite ? ' starred' : '')}
      type="button" aria-label={title} aria-pressed={item.favorite} title={title} disabled={save.isPending}
      onClick={() => save.mutate({ path: '/favorites/' + kind + '/' + item.id,
        options: { method: item.favorite ? 'DELETE' : 'PUT' },
      })}>
      {save.isPending ? <LoaderCircle className="spin" size={16} aria-hidden />
        : <Star size={17} fill={item.favorite ? 'currentColor' : 'none'} aria-hidden />}
    </button>
    {save.isError && <Dialog size="small" title={title} onClose={save.reset}>
      <Problem reason={save.error} />
    </Dialog>}
  </>
}

export function useCatalogLabel() {
  const { locale } = useLocale()
  return useCallback((item: Pick<DictionaryEntry, 'name' | 'name_en'>) => (
    locale === 'en' ? item.name_en || item.name : item.name
  ), [locale])
}

export const templateHints = {
  DISCOVERY: 'discoveryTemplateHint', SERVICE: 'serviceTemplateHint', STANDARD: 'standardHint', CLASSIC: 'classicHint', BLANK: 'blankHint', SCRUM: 'scrumHint',
  KANBAN: 'kanbanHint', MARKETING: 'marketingHint', RECRUITING: 'recruitingHint', PROCUREMENT: 'procurementHint',
} as const

function CreateProject({ close }: { close: () => void }) {
  const t = useText(projectText)
  const { path, notify, tenant } = useSite()
  const navigate = useNavigate()
  const refreshAccess = useRefreshAccess()
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [kind, setKind] = useState<Project['kind']>('SOFTWARE')
  const service = useFeature('SERVICE')
  const discovery = useFeature('DISCOVERY')
  function enabled(value: Project['kind']) {
    return value === 'DISCOVERY' ? discovery : value === 'SERVICE' ? service : true
  }
  const [template, setTemplate] = useState<ProjectDetail['template']>('STANDARD')
  const [mode, setMode] = useState<Project['management_mode']>('TEAM')
  const [schemeId, setSchemeId] = useState('')
  const admin = canManageTeam(tenant.role)
  const schemes = usePages<SchemeItem>('/schemes?management_mode=COMPANY&limit=100', admin && mode === 'COMPANY')
  function chooseScheme(id: string) {
    const item = schemes.items.find(row => row.id === id)
    setSchemeId(id)
    if (item) { setKind(item.kind); setTemplate(item.template) }
  }
  function chooseTemplate(value: ProjectDetail['template']) {
    setTemplate(value)
    const suggested = templateKinds[value]
    if (suggested) setKind(suggested)
  }
  const [checked, setChecked] = useState(false)
  const save = useCommand<Project>(async (project) => {
    await refreshAccess()
    close()
    notify(t('created'))
    navigate(path(project.kind === 'DISCOVERY' ? '/discovery/' + project.key + '/list' : projectRoute(project)))
  })
  const taken = failure(save.error).code === 'PROJECT_KEY_TAKEN'
  const validKey = validProjectKey(key)
  const validName = validProjectName(name)
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    setChecked(true)
    if (!validKey || !validName) {
      const field = event.currentTarget.elements.namedItem(!validName ? 'name' : 'key')
      if (field instanceof HTMLElement) field.focus()
      return
    }
    save.mutate({ path: '/projects', options: {
      method: 'POST', body: { name: name.trim(), key, kind, template, ...(admin && mode === 'COMPANY' && {
        management_mode: mode, scheme_id: schemeId || undefined,
      }) },
    } })
  }
  return <Dialog title={t('newProject')} onClose={close} busy={save.isPending}>
    <form className="dialog-form" noValidate onSubmit={submit}>
      <label className="field">{t('projectName')}
        <input data-focus className="control" required name="name" autoComplete="off"
          value={name} onChange={(event) => setName(event.target.value)} placeholder={t('nameExample')}
          aria-invalid={checked && !validName} />
        {checked && !validName && <span className="field-error" role="alert">{t('nameInvalid')}</span>}
      </label>
      <label className="field">{t('projectKey')}
        <input className="control" name="key" required autoComplete="off" autoCapitalize="characters" spellCheck={false}
          placeholder="SHOP" value={key} aria-invalid={taken || (checked && !validKey)}
          onChange={(event) => { setKey(event.target.value.toUpperCase()); if (taken) save.reset() }} />
        {taken || (checked && !validKey)
          ? <span className="field-error" role="alert">{t(taken ? 'keyTaken' : 'keyInvalid')}</span>
          : <span className="field-hint">{t('keyHint')} {validKey && <strong>{t('keyExample')} · {key}-1</strong>}</span>}
      </label>
      <fieldset className="kind-options" disabled={!!schemeId}>
        <legend>{t('kind')}</legend>
        <div className="grid-pair">
          {projectKinds.filter(enabled).map((value) => {
            const Icon = { SOFTWARE: Code2, BUSINESS: BriefcaseBusiness, SERVICE: LifeBuoy, DISCOVERY: Lightbulb }[value]
            const hints = { SOFTWARE: 'softwareHint', BUSINESS: 'businessHint', SERVICE: 'serviceHint', DISCOVERY: 'discoveryHint' } as const
            return <label className="kind-option" key={value}>
              <input className="sr-only" type="radio" name="kind" checked={kind === value} onChange={() => {
                setKind(value)
                if (!compatibleTemplate(value, template)) setTemplate(dedicatedTemplate(value) ?? 'STANDARD')
              }} />
              <span><Icon size={18} aria-hidden />{t(value)}{kind === value && <Check size={15} aria-hidden />}</span>
              <span className="small">{t(hints[value])}</span>
            </label>
          })}
        </div>
      </fieldset>
      <label className="field">{t('template')}
        <select className="control" disabled={!!schemeId} value={template}
          onChange={event => chooseTemplate(event.target.value as ProjectDetail['template'])}>
          {templates.filter(key => compatibleTemplate(kind, key)).map(key => <option value={key} key={key}>{t(key)}</option>)}
        </select>
        <span className="field-hint">{t(templateHints[template])}</span>
      </label>
      {admin && <label className="field">{t('management')}
        <select className="control" value={mode} onChange={event => {
          setMode(event.target.value as Project['management_mode'])
          setSchemeId('')
        }}>
          <option value="TEAM">{t('TEAM')}</option>
          <option value="COMPANY">{t('COMPANY')}</option>
        </select>
      </label>}
      {admin && mode === 'COMPANY' && <>
        <label className="field">{t('sharedScheme')}
          <select className="control" value={schemeId} onChange={event => chooseScheme(event.target.value)}>
            <option value="">{t('newScheme')}</option>
            {schemes.items.filter(item => enabled(item.kind)).map(item => <option key={item.id} value={item.id}>
              {item.name} · {t(item.template)} · {t('revision')} {item.revision}
            </option>)}
          </select>
        </label>
        <p className="field-hint">{t('sharedHint')}</p>
        {schemes.isPending && <Loading />}
        {schemes.isError && <Problem reason={schemes.error} retry={() => void schemes.refetch()} />}
        <More list={schemes} />
      </>}
      {save.isError && !taken && <Problem reason={save.error} />}
      <div className="dialog-actions">
        <Cancel onClick={close} disabled={save.isPending} />
        <Submit busy={save.isPending} icon={Plus}>{t('newProject')}</Submit>
      </div>
    </form>
  </Dialog>
}

function useIndex() {
  return usePages<Project>('/projects?limit=100')
}

type Projects = ReturnType<typeof useIndex> & { create: (() => void) | null }
const ProjectsContext = createContext<Projects | null>(null)

export function useOrganizationPermissions() {
  const { key, api } = useSite()
  const resource = '/organization/permissions'
  return useQuery({
    queryKey: [...key, resource],
    queryFn: ({ signal }) => api.request<{permissions:string[]}>(resource, { signal }),
  })
}

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const access = useOrganizationPermissions()
  const [creating, setCreating] = useState(false)
  const result = useIndex()
  const open = useCallback(() => setCreating(true), [])
  const create = access.data?.permissions.includes('project.create') ? open : null
  return <ProjectsContext.Provider value={{ ...result, create }}>
    {children}
    {creating && create && <CreateProject close={() => setCreating(false)} />}
  </ProjectsContext.Provider>
}

export function useProjectSearch(query: string, options: { archived?: boolean; limit?: number; enabled?: boolean } = {}) {
  const params = new URLSearchParams()
  if (options.archived) params.set('archived', 'true')
  params.set('limit', String(options.limit ?? 100))
  if (query) params.set('q', query)
  return usePages<Project>('/projects?' + params, options.enabled ?? true)
}

export function useProjects() {
  const result = useContext(ProjectsContext)
  if (!result) throw new Error('Missing projects context')
  return result
}

// A direct link can point beyond the loaded pages. Share its normal by-key
// query with the page while leaving the paginated list and its cursor intact.
export function useCommandProjects() {
  const catalog = useProjects()
  const key = useMatch('/t/:slug/p/:key/:view')?.params.key?.toUpperCase()
  const missing = !!key && !catalog.items.some(item => item.key === key)
  const { project, reason } = useProjectByKey(missing ? key : '')
  const extra = missing && !reason && project && project.key === key && !project.archived_at ? project : null
  const items = extra ? [extra, ...catalog.items] : catalog.items
  const pending = missing && !project && !reason
  return { ...catalog, items, target: pending ? undefined : commandTarget(items, key) }
}

export function useProject(id?: string) {
  const { key, api } = useSite()
  const resource = '/projects/' + encodeURIComponent(id ?? '')
  return useQuery({
    queryKey: [...key, resource], enabled: Boolean(id),
    queryFn: ({ signal }) => api.request<ProjectDetail>(resource, { signal }),
  })
}

export function useProjectByKey(key: string) {
  const { items, isPending } = useProjects()
  const { key: scope, api } = useSite()
  const normalized = key.toUpperCase()
  const selected = items.find((item) => item.key === normalized)
  // A direct link can refer to an archived project or to a later page of the index.
  const resource = selected ? '/projects/' + selected.id : '/projects/by-key/' + encodeURIComponent(normalized)
  const valid = validProjectKey(normalized)
  const detail = useQuery({
    queryKey: [...scope, resource], enabled: !isPending && valid,
    queryFn: ({ signal }) => api.request<ProjectDetail>(resource, { signal }),
  })
  return {
    project: detail.data,
    reason: valid ? detail.error : { status: 404 },
    retry: () => { if (valid) void detail.refetch() },
  }
}
