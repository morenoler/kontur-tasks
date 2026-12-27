const mentionUrl = /^user:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function safeMarkdownLink(value: string) {
  if (mentionUrl.test(value)) return value
  if (!/^(?:https?:\/\/|mailto:)/i.test(value) || Array.from(value).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) return ''
  try {
    const url = new URL(value)
    if (url.protocol === 'mailto:') return url.pathname ? url.href : ''
    return url.hostname && !url.username && !url.password ? url.href : ''
  } catch {
    return ''
  }
}

export function mentionText(name: string, id: string) {
  return '@[' + name.replace(/[[\]\\\r\n]/g, ' ').trim() + '](user:' + id + ') '
}

export const tools = {
  bold: ['**', '**'], italic: ['_', '_'], code: ['`', '`'], list: ['- ', ''], link: ['[', '](https://)'],
} as const

export function surround(text: string, start: number, end: number, left: string, right: string) {
  const result = text.slice(0, start) + left + text.slice(start, end) + right + text.slice(end)
  return { text: result, start: start + left.length, end: end + left.length }
}
