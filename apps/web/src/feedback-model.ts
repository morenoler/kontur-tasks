import type { SignalInput } from '../../../packages/contracts/src/feedback.js'

export const inboxPath = (project: string) => '/projects/' + project + '/feedback'
export const itemPath = (id: string) => '/feedback/items/' + encodeURIComponent(id)
export const signalPath = (id: string) => '/feedback/signals/' + encodeURIComponent(id)
export const feedbackPath = (key: string) => '/discovery/' + encodeURIComponent(key) + '/feedback'
export type Fragment = SignalInput['excerpts'][number]
export const fragmentKey = (part: Fragment) => [part.item_id, part.revision, part.start, part.end].join('/')
export function quote(text: string, start: number, end: number) {
  const points = Array.from(text)
  return Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    end > start &&
    end <= points.length &&
    end - start <= 4000
    ? points.slice(start, end).join('')
    : ''
}

// Textarea selection uses UTF-16 offsets and folds CRLF to one line break.
// Convert both boundaries back to exact code points in the immutable source.
export function fragmentBounds(text: string, first: number, last: number) {
  let offset = 0
  let point = 0
  const boundaries = new Map<number, number>([[0, 0]])
  for (const [value] of text.matchAll(/\r\n|[\s\S]/gu)) {
    offset += value === '\r\n' ? 1 : value.length
    point += value === '\r\n' ? 2 : 1
    boundaries.set(offset, point)
  }
  const start = boundaries.get(first),
    end = boundaries.get(last)
  if (start === undefined || end === undefined || start >= end) return null
  return { start, end }
}
