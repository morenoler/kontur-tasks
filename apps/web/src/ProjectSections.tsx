import { Check, ChevronDown, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { NavLink } from 'react-router-dom'
import { useText } from './locale'
import { projectText } from './project-text'
import { Dialog } from './ui'

interface Section {
  id: string
  to: string
  label: string
  icon: LucideIcon
}

function step(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const links = Array.from(event.currentTarget.querySelectorAll('a'))
  const current = links.indexOf(event.target as HTMLAnchorElement)
  if (current < 0) return
  const last = links.length - 1
  let index: number
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      index = current === last ? 0 : current + 1
      break
    case 'ArrowLeft':
    case 'ArrowUp':
      index = current === 0 ? last : current - 1
      break
    case 'Home':
      index = 0
      break
    case 'End':
      index = last
      break
    default:
      return
  }
  event.preventDefault()
  links[index]?.focus()
}

function reveal(nav: HTMLElement, link: Element) {
  const box = nav.getBoundingClientRect()
  const item = link.getBoundingClientRect()
  if (item.left < box.left + 10 || item.right > box.right - 10)
    nav.scrollLeft += item.left - box.left - (box.width - item.width) / 2
}

export function ProjectSections({ items, active }: { items: Section[]; active: string }) {
  const t = useText(projectText)
  const tabs = useRef<HTMLElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  const focusNext = useRef<string | null>(null)
  const [overflow, setOverflow] = useState(false)
  const [open, setOpen] = useState(false)
  const current = items.find((i) => i.id === active) ?? items[0]
  const labels = items.map((item) => item.label).join('|')
  useLayoutEffect(() => {
    const nav = tabs.current
    const wrapper = nav?.parentElement
    if (!nav || !wrapper) return
    const edges = () => {
      nav.toggleAttribute('data-left', nav.scrollLeft > 1)
      nav.toggleAttribute('data-right', nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1)
    }
    const resize = () => {
      // Measure against the whole row so the button can disappear as soon as the links fit.
      setOverflow(nav.scrollWidth > wrapper.clientWidth + 1)
      const selected = nav.querySelector('a:focus-visible') ?? nav.querySelector('[aria-current="page"]')
      if (selected && !nav.matches(':active')) reveal(nav, selected)
      edges()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(wrapper)
    observer.observe(nav)
    for (const link of nav.children) observer.observe(link)
    nav.addEventListener('scroll', edges)
    resize()
    return () => {
      observer.disconnect()
      nav.removeEventListener('scroll', edges)
    }
  }, [active, labels])
  useLayoutEffect(() => {
    if (open) {
      choices.current?.querySelector('[data-focus]')?.scrollIntoView({ block: 'nearest' })
    } else if (focusNext.current) {
      const link = tabs.current?.querySelector<HTMLAnchorElement>(
        '[data-section="' + focusNext.current + '"]',
      )
      focusNext.current = null
      link?.focus({ preventScroll: true })
    }
  }, [open])
  return (
    <div className="project-sections">
      <nav
        ref={tabs}
        className="view-tabs"
        aria-label={t('sections')}
        onKeyDown={step}
        onFocus={(e) => {
          // Pointer focus happens before click. Recentring under a pressed
          // pointer would deliver the release to another tab.
          if (e.target.matches(':focus-visible') && !e.currentTarget.matches(':active'))
            reveal(e.currentTarget, e.target)
        }}
      >
        {items.map(({ id, icon: Icon, to, label }) => (
          <NavLink
            key={id}
            data-section={id}
            className={'view-tab project-tab-' + id}
            to={to}
            title={label}
            aria-label={label}
          >
            <Icon size={16} aria-hidden />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
      {(overflow || open) && (
        <button
          type="button"
          className="icon-button sections-open"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={t('allSections')}
          title={t('allSections')}
          onClick={(e) => {
            e.currentTarget.focus({ preventScroll: true })
            setOpen(true)
          }}
        >
          <ChevronDown size={19} aria-hidden />
        </button>
      )}
      {open && (
        <Dialog title={t('allSections')} size="small" onClose={() => setOpen(false)}>
          <div className="sections-list" ref={choices} onKeyDown={step}>
            {items.map(({ id, icon: Icon, to, label }) => (
              <NavLink
                key={id}
                to={to}
                data-focus={id === current?.id ? '' : undefined}
                onClick={(e) => {
                  if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.button !== 0) return
                  focusNext.current = id
                  setOpen(false)
                }}
              >
                <Icon size={17} aria-hidden />
                {label}
                {id === active && <Check size={18} aria-hidden />}
              </NavLink>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  )
}
