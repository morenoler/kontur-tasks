import { Bold, Code, Italic, Link2, List, type LucideIcon } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { issueText } from './issue-text'
import { useText } from './locale'
import { safeMarkdownLink, surround, tools } from './markdown-tools'
import './styles/markdown.css'

const elements = [
  'p', 'br', 'em', 'strong', 'del', 'ul', 'ol', 'li', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'code', 'pre', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
]
const plugins = [remarkGfm]
const icons: Record<keyof typeof tools, LucideIcon> = { bold: Bold, italic: Italic, list: List, code: Code, link: Link2 }

export function Markdown({ children }: { children: string }) {
  return <div className="markdown">
    <ReactMarkdown remarkPlugins={plugins} allowedElements={elements} skipHtml unwrapDisallowed
      urlTransform={safeMarkdownLink}
      components={{
        a: ({ href, children }) => {
          if (!href) return <>{children}</>
          if (href.startsWith('user:')) return <span className="mention">{children}</span>
          return <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>
        },
        h1: ({ children }) => <h3>{children}</h3>,
        h2: ({ children }) => <h3>{children}</h3>,
        table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
      }}>{children}</ReactMarkdown>
  </div>
}

export function MarkdownEditor({ value, onChange, label, rows = 4, placeholder, error, extra, onSubmit, autoFocus }: {
  value: string; onChange: (value: string) => void; label: string; rows?: number; placeholder?: string
  error?: string; extra?: (insert: (text: string) => void, range: () => {start:number;end:number}) => ReactNode; onSubmit?: () => void; autoFocus?: boolean
}) {
  const id = useId()
  const t = useText(issueText)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [preview, setPreview] = useState(false)
  const selection = useRef<ReturnType<typeof surround> | null>(null)
  useLayoutEffect(() => {
    // Restore the caret in the same commit as the controlled value. A later
    // animation frame could take focus back from the next keyboard action.
    const pending = selection.current
    selection.current = null
    const area = ref.current
    if (!pending || !area || area.hidden || value !== pending.text) return
    area.focus()
    area.setSelectionRange(pending.start, pending.end)
  }, [value])
  function apply(left: string, right = '') {
    const area = ref.current
    if (!area) return
    const result = surround(value, area.selectionStart, area.selectionEnd, left, right)
    selection.current = result
    onChange(result.text)
  }
  return <div className="field">
    <label htmlFor={id}>{label}</label>
    <div className={'editor' + (error ? ' editor-error' : '')}>
      <div className="editor-toolbar">
        {!preview && (Object.keys(tools) as (keyof typeof tools)[]).map((key) => {
          const Icon = icons[key]
          return <button key={key} type="button" className="icon-button" title={t(key)} aria-label={t(key)}
            onClick={() => apply(tools[key][0], tools[key][1])}><Icon size={15} aria-hidden /></button>
        })}
        {!preview && extra?.(apply, () => ({
          start: ref.current?.selectionStart ?? 0, end: ref.current?.selectionEnd ?? 0,
        }))}
        <button type="button" className="button plain compact" onClick={() => setPreview(!preview)}
          aria-pressed={preview}>{t(preview ? 'beginEdit' : 'preview')}</button>
      </div>
      {preview && <div className="editor-preview"><Markdown>{value}</Markdown></div>}
      <textarea id={id} className="editor-text" ref={ref} value={value} rows={rows} hidden={preview}
        autoFocus={autoFocus} placeholder={placeholder} aria-invalid={Boolean(error)}
        onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && onSubmit) {
            event.preventDefault()
            onSubmit()
          }
        }} />
    </div>
    {error && <span className="field-error" role="alert">{error}</span>}
  </div>
}
