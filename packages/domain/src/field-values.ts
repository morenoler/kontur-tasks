import { z } from 'zod'
import type { FieldDefinition, FieldKind, FieldValue } from '../../contracts/src/fields.js'

type Options = FieldDefinition['options']
const date = z.iso.date()
const instant = z.iso.datetime({ offset: true })
const uuid = z.uuid()
function validUrl(value: string) {
  if (value.length > 2048 || !/^https?:\/\//i.test(value) || /\s/.test(value) || !URL.canParse(value))
    return false
  const url = new URL(value)
  return !!url.hostname && !url.username && !url.password
}

export function normalizedValue(
  kind: FieldKind,
  input: FieldValue,
  options: Options,
  previous: FieldValue = null,
): FieldValue | undefined {
  if (
    input === null ||
    (typeof input === 'string' && !input.trim() && ['LONG_TEXT', 'TEXT', 'URL'].includes(kind)) ||
    (kind === 'MULTI_SELECT' && Array.isArray(input) && !input.length)
  )
    return null
  switch (kind) {
    case 'TEXT':
    case 'LONG_TEXT':
      return typeof input === 'string' &&
        !input.includes('\0') &&
        (kind === 'LONG_TEXT' ? input.length <= 100000 : [...input].length <= 255 && !/[\r\n]/.test(input))
        ? input
        : undefined
    case 'NUMBER':
      return typeof input === 'number' && Number.isFinite(input) && Math.abs(input) <= Number.MAX_SAFE_INTEGER
        ? input
        : undefined
    case 'CHECKBOX':
      return typeof input === 'boolean' ? input : undefined
    case 'DATE':
      return typeof input === 'string' && date.safeParse(input).success && !input.startsWith('0000-')
        ? input
        : undefined
    case 'DATETIME': {
      if (
        typeof input !== 'string' ||
        !instant.safeParse(input).success ||
        !Number.isFinite(Date.parse(input))
      )
        return
      const iso = new Date(input).toISOString()
      return iso.length === 24 && !iso.startsWith('0000-') ? iso : undefined
    }
    case 'URL':
      return typeof input === 'string' && validUrl(input) ? input : undefined
    case 'USER':
      return typeof input === 'string' && uuid.safeParse(input).success ? input.toLowerCase() : undefined
    case 'SINGLE_SELECT':
    case 'MULTI_SELECT': {
      const multi = kind === 'MULTI_SELECT'
      if (multi ? !Array.isArray(input) : typeof input !== 'string') return
      const ids = Array.isArray(input) ? input : [String(input)]
      const prior = Array.isArray(previous) ? previous : [previous]
      const allowed = options.filter((o) => o.active || prior.includes(o.id)).map((o) => o.id)
      if (ids.length !== new Set(ids).size || ids.some((id) => !allowed.includes(id))) return
      return multi ? allowed.filter((id) => ids.includes(id)) : ids[0]
    }
  }
}

/** Conversions must account for every value. No truncation, ambiguous list
 * flattening, locale-dependent dates or implicit string-to-boolean truthiness. */
export function convertValue(value: FieldValue, kind: FieldKind, options: Options): FieldValue | undefined {
  if (value === null) return null
  let candidate: FieldValue = value
  if (kind === 'TEXT' || kind === 'LONG_TEXT') {
    if (Array.isArray(value)) {
      if (value.length !== 1) return
      candidate = value[0]!
    } else candidate = String(value)
  } else if (kind === 'NUMBER' && typeof value === 'string') {
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return
    const n = Number(value)
    if (String(n) !== value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')) return
    candidate = n
  } else if (kind === 'CHECKBOX' && (value === 'true' || value === 'false')) candidate = value === 'true'
  else if (kind === 'SINGLE_SELECT' && Array.isArray(value) && value.length === 1) candidate = value[0]!
  else if (kind === 'MULTI_SELECT' && typeof value === 'string') candidate = [value]
  return normalizedValue(kind, candidate, options, value)
}
