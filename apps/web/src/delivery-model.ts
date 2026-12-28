import type { ReleaseNotes, NotesInput } from '../../../packages/contracts/src/development.js'

export const fields = [
  'key',
  'summary',
  'type',
  'status',
  'resolution',
] as const satisfies readonly NotesInput['fields'][number][]

export function leadTime(seconds: number | null, locale: string) {
  if (seconds === null) return null
  const [value, unit] =
    seconds >= 3600
      ? ([seconds / 3600, 'hours'] as const)
      : seconds >= 60
        ? ([seconds / 60, 'minutes'] as const)
        : ([seconds, 'seconds'] as const)
  return { value: value.toLocaleString(locale, { maximumFractionDigits: 2 }), unit }
}

// Only the three blocks emitted by the release renderer are supported.
// Decode text as text nodes. Never mount markup supplied by issue fields.
export function previewBlocks(source: string) {
  function decode(text: string) {
    return text
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&amp;', '&')
  }
  return Array.from(source.matchAll(/<(h1|h2|li)>([^<]*)<\/\1>/g), (block) => ({
    kind: block[1]!,
    value: decode(block[2]!),
  }))
}

export function downloadNotes(file: ReleaseNotes) {
  const type = file.format === 'HTML' ? 'text/html' : 'text/markdown'
  const prefix = file.format === 'HTML' ? '<meta charset="utf-8">\n' : ''
  const blob = new Blob([prefix, file.content], { type: type + ';charset=utf-8' })
  const link = document.createElement('a'),
    address = URL.createObjectURL(blob)
  link.download = file.filename
  link.href = address
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(address), 30000)
}
