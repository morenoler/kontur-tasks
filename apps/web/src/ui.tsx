import { AlertCircle, ChevronDown, CircleSlash, Inbox, LoaderCircle, RotateCw, Search, X, type LucideIcon } from 'lucide-react'
import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from 'react'
import { failure } from './identity'
import { common, useText } from './locale'
import { errorKey, initials, toneIndex } from './organization'
import { errorText } from './team-text'
import './styles/widgets.css'

export function Avatar({ name, id = name, size = 'regular' }: {
  name: string; id?: string; size?: 'tiny' | 'small' | 'regular' | 'large' | 'huge'
}) {
  return <span aria-hidden className={`avatar avatar-${size} tone-${toneIndex(id)}`}
    data-initials={initials(name) || '–'} />
}

// A live update can turn Save into Apply to latest while the user is typing.
// Keep the shortcut useful, but don't let it silently accept the new revision.
export function requireConfirmation(event: ReactKeyboardEvent<HTMLFormElement>) {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.defaultPrevented) return
  const field = event.target
  if (field instanceof HTMLButtonElement && field.type === 'submit' && event.repeat) {
    event.preventDefault()
    return
  }
  const shortcut = field instanceof HTMLTextAreaElement && (event.ctrlKey || event.metaKey)
  const inlineSelect = field instanceof HTMLSelectElement && event.currentTarget.classList.contains('cell-editor')
  if (!(field instanceof HTMLInputElement || inlineSelect || shortcut)) return
  event.preventDefault()
  event.stopPropagation()
  event.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus()
}

export function Submit({ busy, disabled, waiting, children, danger = false, icon: Icon }: {
  busy: boolean; disabled?: boolean; waiting?: boolean; children: ReactNode; danger?: boolean; icon?: LucideIcon
}) {
  return <button type="submit" className={'button ' + (danger ? 'danger' : 'primary')}
    disabled={disabled || busy} aria-busy={busy || !!waiting} aria-disabled={waiting || undefined}
    onClick={waiting ? e => e.preventDefault() : undefined}>
    {busy || waiting ? <LoaderCircle size={16} aria-hidden className="spin" /> : Icon && <Icon aria-hidden size={16} />}
    {children}
  </button>
}

export function Cancel({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const t = useText(common)
  return <button className="button plain" type="button" disabled={disabled} onClick={onClick}>{t('cancel')}</button>
}

export function Dialog({ title, children, onClose, busy, size = 'regular', className = '' }: {
  title: ReactNode; children: ReactNode; onClose: () => void; busy?: boolean
  size?: 'small' | 'regular' | 'wide' | 'drawer' | 'full'; className?: string
}) {
  const t = useText(common)
  const id = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const pointerOutside = useRef(false)
  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    const previous = document.activeElement
    dialog.showModal()
    const field = dialog.querySelector<HTMLElement>('[data-focus]')
    field?.focus({ preventScroll: true })
    return () => {
      dialog.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  return <dialog ref={ref} aria-labelledby={id} className={`dialog dialog-${size} ${className}`}
    onCancel={(event) => {
      event.preventDefault()
      // Only the topmost dialog owns Escape. React also dispatches cancel to its parents.
      event.stopPropagation()
      if (!busy) onClose()
    }}
    onPointerDown={(event) => { pointerOutside.current = event.target === event.currentTarget }}
    onClick={(event) => {
      if (!busy && pointerOutside.current && event.target === event.currentTarget) onClose()
      pointerOutside.current = false
    }}>
    <div className="dialog-content">
      <header className="dialog-head">
        <h2 id={id}>{title}</h2>
        <button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label={t('close')}>
          <X size={20} aria-hidden />
        </button>
      </header>
      {children}
    </div>
  </dialog>
}

// WebKit can focus a containing dialog or scroll region between pointerdown
// and click. Removing the popup on that focus event swallows the selection.
// A real press on the backdrop still dismisses it via pointerdown.
export function outsidePopup(event: Event, root: HTMLElement | null) {
  const target = event.target
  if (!root || !(target instanceof Node) || root.contains(target)) return false
  return event.type !== 'focusin' || !target.contains(root)
}

export function Dropdown({ label, trigger, children, buttonClass = 'button', side = 'end', className = '', disabled }: {
  label: string; trigger: ReactNode; children: (close: () => void) => ReactNode
  buttonClass?: string; side?: 'start' | 'end'; className?: string; disabled?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const close = useCallback(() => {
    setOpen(false)
    button.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (outsidePopup(event, root.current)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      close()
    }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open, close])

  return <div ref={root} className={'dropdown ' + className}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        event.preventDefault()
        event.stopPropagation()
        close()
      }
    }}>
    <button ref={button} className={buttonClass} type="button" disabled={disabled}
      onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setOpen(!open) }} title={label} aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}>
      {trigger}
    </button>
    {open && <div id={id} className={'dropdown-body align-' + side}>{children(close)}</div>}
  </div>
}

export function Problem({ reason, retry, children }: { reason: unknown; retry?: () => void; children?: ReactNode }) {
  const t = useText(errorText)
  const base = useText(common)
  const key = errorKey(reason)
  const { trace_id } = failure(reason)
  const denied = key === 'missing' || key === 'denied'
  const Icon = denied ? CircleSlash : AlertCircle
  return <div className="note error problem" role="alert">
    <Icon size={17} aria-hidden />
    <div className="problem-content">
      <div>{children ?? t(key)}</div>
      {trace_id && !denied && <details className="small"><summary>{t('trace')}</summary><code>{trace_id}</code></details>}
      {retry && !denied && <button className="button compact" type="button" onClick={retry}>
        <RotateCw aria-hidden size={14} />{base('reload')}
      </button>}
    </div>
  </div>
}

export function Blank({ title, icon: Icon = Inbox, hint, children }: {
  title: string; icon?: LucideIcon; hint?: string; children?: ReactNode
}) {
  return <div className="blank">
    <span className="blank-icon"><Icon size={24} aria-hidden /></span>
    <h2>{title}</h2>
    {hint && <p className="muted">{hint}</p>}
    {children}
  </div>
}

export function SearchBox({ value, onChange, label, clear, autoFocus, maxLength, placeholder }: {
  value: string; onChange: (q: string) => void; label: string; clear: string; autoFocus?: boolean; maxLength?: number; placeholder?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  return <div className="searchbox">
    <Search size={16} aria-hidden />
    <input ref={input} className="control" type="search" autoFocus={autoFocus} maxLength={maxLength} value={value}
      onChange={(event) => onChange(event.target.value)} placeholder={placeholder ?? label} aria-label={label} />
    {value && <button aria-label={clear} type="button" className="icon-button" onClick={() => {
      onChange('')
      input.current?.focus()
    }}><X size={15} aria-hidden /></button>}
  </div>
}

export function More({ list }: { list: {
  hasNextPage: boolean; isFetchingNextPage: boolean; fetchNextPage: () => Promise<unknown>
} }) {
  const t = useText(common)
  if (!list.hasNextPage) return null
  return <div className="load-more">
    <button className="button" type="button" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage}>
      {list.isFetchingNextPage ? <LoaderCircle className="spin" size={15} aria-hidden />
        : <ChevronDown size={16} aria-hidden />}{t('more')}
    </button>
  </div>
}
