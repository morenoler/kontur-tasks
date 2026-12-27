import type { DisplayField, FieldValue } from '../../../packages/contracts/src/fields.js'

export type Values = Record<string, FieldValue>
/** Format the local wall time in the profile zone, independent of the browser zone. */
export function localMinute(instant: string, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant))
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`
}
export function instantValue(input: string, timezone: string) {
  if (!input) return null
  const wall = Date.parse(input + 'Z')
  if (!Number.isFinite(wall)) return undefined
  let time = wall
  for (let i = 0; i < 4; i++) {
    const iso = new Date(time).toISOString()
    const local = localMinute(iso, timezone)
    if (local === input) return iso
    time += wall - Date.parse(local + 'Z')
  }
  // The local time fell into a daylight saving gap.
  return undefined
}
export function fieldInput(field: DisplayField, timezone: string) {
  if (field.kind === 'DATETIME' && typeof field.value === 'string') return localMinute(field.value, timezone)
  return field.value
}
export function fieldPatch(fields: DisplayField[], draft: Values, timezone: string) {
  const values: Values = {}
  const errors: Record<string, 'required' | 'invalid'> = {}
  for (const field of fields) {
    if (!field.writable) continue
    const { id, required, kind } = field
    const current = fieldInput(field, timezone)
    const raw = Object.hasOwn(draft, id) ? draft[id]! : current
    const empty =
      raw === null || (typeof raw === 'string' && !raw.trim()) || (Array.isArray(raw) && !raw.length)
    if (required && empty) errors[id] = 'required'
    if (JSON.stringify(current) === JSON.stringify(raw)) continue
    let value: FieldValue | undefined = empty ? null : raw
    if (typeof value === 'string') {
      if (kind === 'DATETIME') value = instantValue(value, timezone)
      else if (kind === 'NUMBER') {
        const n = value.trim().replace(',', '.')
        value = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(n) && Number.isFinite(Number(n)) ? Number(n) : undefined
      } else if (kind === 'URL' && (!/^https?:\/\//i.test(value) || !URL.canParse(value))) value = undefined
      else if (kind === 'TEXT' && [...value].length > 255) value = undefined
    }
    if (value === undefined) errors[id] = 'invalid'
    else if (JSON.stringify(field.value) !== JSON.stringify(value)) values[id] = value
  }
  return { errors, body: Object.keys(values).length ? { custom_fields: values } : {} }
}
