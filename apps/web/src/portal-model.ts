export function serviceSlug(value: string) {
  return /^[a-z][a-z0-9-]{1,62}$/.test(value)
}
export function portalColor(value: string) {
  return /^#[0-9a-f]{6}$/i.test(value) ? value : '#2454c5'
}
export type RequestFilter = 'open' | 'closed' | 'all'
export function requestSearch(text: string, filter: RequestFilter) {
  const params = new URLSearchParams()
  const value = text.trim().slice(0, 200)
  if (value) params.set('q', value)
  if (filter !== 'all') params.set('closed', String(filter === 'closed'))
  return params.toString()
}
