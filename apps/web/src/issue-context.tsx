import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import {
  createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState,
  type MouseEvent, type ReactNode,
} from 'react'
import { Link, useLocation, type Location } from 'react-router-dom'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { issueResource, issueRoute, type MoveSubject, type NewIssue } from './issue-model'
import { issueText } from './issue-text'
import { common, useText } from './locale'
import { useCommandProjects, useProjects } from './project-context'
import { projectText } from './project-text'
import { Dialog } from './ui'
import { useInvalidate, useSite } from './work-context'
import './styles/issues.css'

const IssueForm = lazy(() => import('./IssueForm'))
const MoveIssue = lazy(() => import('./MoveIssue'))
const browsing = crypto.randomUUID()

export type MoveRequest = {
  issue: MoveSubject
  targets?: string[]
  auto?: boolean
  onComplete?: () => void
}

interface Actions {
  create?: (request?: NewIssue) => void
  edit: (issue: IssueDetail) => void
  move: (request: MoveRequest) => void
  moving: string | null
}

const IssueContext = createContext<Actions | null>(null)

export function editableTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(
    'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"],[role="searchbox"]',
  ))
}

export function IssueProvider({ children }: { children: ReactNode }) {
  const preferred = useCommandProjects().target?.id
  const t = useText(issueText)
  const [creating, setCreating] = useState<NewIssue>()
  const [editing, setEditing] = useState<IssueDetail>()
  const [moving, setMoving] = useState<MoveRequest>()
  const create = useCallback((request?: NewIssue) => {
    setCreating({ projectId: preferred, ...request })
  }, [preferred])
  const actions = useMemo<Actions>(() => ({
    create: preferred ? create : undefined, edit: setEditing, move: setMoving, moving: moving?.issue.id ?? null,
  }), [create, preferred, moving])

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          editableTarget(event.target) || document.querySelector('dialog[open]')) return
      if (event.code === 'KeyC' && actions.create) {
        event.preventDefault()
        actions.create()
      }
    }
    window.addEventListener('keydown', keyboard)
    return () => window.removeEventListener('keydown', keyboard)
  }, [actions])

  const closeForm = () => { setEditing(undefined); setCreating(undefined) }
  const closeMove = () => { moving?.onComplete?.(); setMoving(undefined) }
  return <IssueContext.Provider value={actions}>
    {children}
    {(creating || editing) && <Suspense fallback={
      <Dialog title={t(editing ? 'editIssue' : 'newIssue')} onClose={closeForm}><Loading /></Dialog>
    }>
      <IssueForm initial={creating} editing={editing} close={closeForm} />
    </Suspense>}
    {moving && <Suspense fallback={
      <Dialog title={t('changeStatus')} onClose={closeMove}><Loading /></Dialog>
    }>
      <MoveIssue request={moving} close={closeMove} />
    </Suspense>}
  </IssueContext.Provider>
}

export function useIssues() {
  const actions = useContext(IssueContext)
  if (!actions) throw new Error('Missing issue context')
  return actions
}

// Native disabled would blur the trigger before the lazy dialog can save
// its return target. Keep it focusable and guard repeated activations here.
export function useStatusAction(issue: MoveSubject) {
  const { move, moving } = useIssues()
  function open(event: MouseEvent<HTMLButtonElement>) {
    if (moving) return
    event.currentTarget.focus({ preventScroll: true })
    move({ issue })
  }
  return { busy: moving === issue.id, open }
}

export function useIssue(issueKey: string, enabled = true) {
  const { api, key } = useSite()
  const path = issueResource(issueKey)
  return useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<IssueDetail>(path, { signal }),
    enabled: enabled && !!issueKey,
  })
}

export function useRefreshIssues() {
  const { key } = useSite()
  const cache = useQueryClient()
  const invalidate = useInvalidate()
  return useCallback((response?: IssueDetail) => {
    if (response?.key) cache.setQueryData([...key, issueResource(response.key)], response)
    return invalidate('/issues/', '/search', '/boards/', '/home', '/notifications')
  }, [key, cache, invalidate])
}

export function CreateButton() {
  const { create } = useIssues()
  const projects = useProjects()
  const base = useText(common)
  const t = useText(issueText)
  const p = useText(projectText)
  if (!create && !projects.create) return null
  const label = create ? t('newIssue') : p('newProject')
  return <button type="button" className="button primary create-global ts-button"
    aria-label={label} title={label + (create ? ' (C)' : '')}
    onClick={() => create ? create() : projects.create?.()}>
    <Plus size={18} aria-hidden /><span>{base('create')}</span>
  </button>
}

export function issueBackground(location: Location, home: string): Location | undefined {
  const state = location.state
  if (state?.windowKey !== browsing || !state.background?.pathname?.startsWith(home + '/')) return undefined
  return state.background
}

export function useIssueNavigation(issueKey: string) {
  const { path } = useSite()
  const location = useLocation()
  const background = issueBackground(location, path(''))
  const inIssue = location.pathname.startsWith(path('/i/'))
  const origin = inIssue ? background : location
  return {
    to: path(issueRoute(issueKey)),
    replace: Boolean(inIssue && background),
    state: origin ? { background: origin, windowKey: browsing } : null,
  }
}

export function IssueLink({ issueKey, children, className, title, onClick, label }: {
  issueKey: string; children: ReactNode; className?: string; title?: string; label?: string
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void
}) {
  const target = useIssueNavigation(issueKey)
  return <Link {...target} className={className} title={title} aria-label={label}
    data-issue-key={issueKey} onClick={onClick}>{children}</Link>
}
