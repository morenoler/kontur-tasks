import {
  Archive, Bell, Boxes, FileText, GitBranch, Info, ListTree, LockKeyhole,
  PanelsTopLeft, ShieldCheck, UsersRound,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useText } from './locale'
import { projectText } from './project-text'
import './styles/settings-index.css'

const destinations = {
  general: Info,
  people: UsersRound,
  tabs: PanelsTopLeft,
  notifications: Bell,
  components: Boxes,
  forms: FileText,
  permissions: ShieldCheck,
  levels: LockKeyhole,
  fields: ListTree,
  process: GitBranch,
  archive: Archive,
} as const

const labels = {
  general: ['Основное', 'General'],
  people: ['Команда', 'Team'],
  tabs: ['Вкладки', 'Tabs'],
  notifications: ['Уведомления', 'Notifications'],
  components: ['Компоненты', 'Components'],
  forms: ['Формы', 'Forms'],
  permissions: ['Права доступа', 'Permissions'],
  levels: ['Уровни доступа', 'Security levels'],
  fields: ['Поля', 'Fields'],
  process: ['Рабочий процесс', 'Workflow'],
  archive: ['Архив', 'Archive'],
} as const

type Anchor = keyof typeof destinations
type Props = { sections: Record<Anchor, ReactNode> }

export function SettingsIndex({ sections }: Props) {
  const title = useText(projectText)
  const t = useText(labels)
  const root = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLElement | null>(null)
  const [active, setActive] = useState<Anchor>('general')
  const visible = (Object.keys(destinations) as Anchor[]).filter(key => sections[key] != null)
  const anchors = visible.join(' ')

  useLayoutEffect(() => {
    const box = root.current
    const pane = box?.closest('main')
    if (!box || !pane) return
    const menu = box.querySelector<HTMLSelectElement>('select')!
    const entries = Array.from(box.querySelectorAll<HTMLElement>('[data-setting]'))
    const update = () => {
      const bounds = pane.getBoundingClientRect()
      const top = bounds.top + menu.offsetHeight
      const last = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2
      // Several short sections can share the same final scroll position.
      const chosen = target.current?.getBoundingClientRect()
      if (!last || !chosen || chosen.top < top - 2 || chosen.top >= bounds.bottom) target.current = null
      const current = last ? target.current ?? entries.at(-1)
        : entries.findLast(entry => entry.getBoundingClientRect().top <= top + 44)
      setActive((current?.dataset.setting as Anchor | undefined) ?? 'general')
    }
    const observer = new ResizeObserver(update)
    observer.observe(box)
    observer.observe(pane)
    pane.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      pane.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [anchors])

  function jump(id: Anchor, moveFocus = true) {
    const section = root.current?.querySelector<HTMLElement>('[data-setting="' + id + '"]')
    if (!section) return
    target.current = section
    if (moveFocus) section.focus({ preventScroll: true })
    section.scrollIntoView({ block: 'start' })
    setActive(id)
  }

  return <div ref={root} className="settings-view settings-index">
    <nav className="settings-jump" aria-label={title('settings')}>
      <select className="control" value={active} aria-label={title('settings')}
        onChange={event => jump(event.target.value as Anchor, false)}
        onKeyDown={event => {
          if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
            event.preventDefault()
            jump(active)
          }
        }}>
        {visible.map(key => <option key={key} value={key}>{t(key)}</option>)}
      </select>
      <div>
        {visible.map(key => {
          const Icon = destinations[key]
          return <button key={key} type="button" onClick={() => jump(key)}
            aria-current={active === key ? 'location' : undefined}>
            <Icon size={16} aria-hidden />{t(key)}
          </button>
        })}
      </div>
    </nav>
    <div className="settings-chapters">
      {visible.map(key => <div data-setting={key} role="group" aria-label={t(key)} tabIndex={-1} key={key}>
        {sections[key]}
      </div>)}
    </div>
  </div>
}
