import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useMemo } from 'react'
import { useSite } from './work-context'
import { useLocale } from './locale'
import { channelKinds } from '../../../packages/contracts/src/service-channel-options.js'

export const serviceChannels = ['PORTAL', ...channelKinds] as const
export function useServiceQuery<T>(path: string, enabled = true, interval: number | false = false) {
  const { key, api } = useSite()
  return useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<T>(path, { signal }),
    enabled,
    refetchInterval: interval,
    // The portal has no internal event stream. Never keep request bodies after the reader leaves.
    gcTime: 0,
  })
}
export function useServiceTime() {
  const { locale } = useLocale()
  const {
    session: {
      user: { timezone },
    },
  } = useSite()
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    })
    return (value: string | null) => (value ? format.format(new Date(value)) : '—')
  }, [timezone, locale])
}
type Control = {
  label: string
  value: string
  onChange: (value: string) => void
  hint?: string
  disabled?: boolean
  required?: boolean
}
export function SelectField({
  label,
  value,
  onChange,
  disabled,
  required,
  hint,
  children,
}: Control & { children: ReactNode }) {
  return (
    <label className="field">
      {label}
      <select
        aria-label={label}
        className="control"
        disabled={disabled}
        required={required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}
export function InputField({
  label,
  value,
  onChange,
  disabled,
  hint,
  required,
  type = 'text',
  maxLength,
  focus,
  placeholder,
}: Control & {
  type?: 'text' | 'date' | 'url' | 'email' | 'search'
  maxLength?: number
  focus?: boolean
  placeholder?: string
}) {
  return (
    <label className="field">
      {label}
      <input
        aria-label={label}
        className="control"
        data-focus={focus || undefined}
        type={type}
        required={required}
        autoComplete="off"
        disabled={disabled}
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}
export function NumberField({
  label,
  value,
  onChange,
  min,
  max = 2147483647,
  hint,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min: number
  max?: number
  hint?: string
}) {
  return (
    <label className="field">
      {label}
      <input
        aria-label={label}
        className="control"
        type="number"
        step={1}
        required
        value={Number.isFinite(value) ? value : ''}
        min={min}
        max={max}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}
export function CheckField({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="svc-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  )
}
export function toggled<T>(items: readonly T[], item: T) {
  return items.includes(item) ? items.filter((it) => it !== item) : [...items, item]
}
export function replaced<T>(items: T[], index: number, item: T) {
  return items.map((row, i) => (i === index ? item : row))
}
export function removed<T>(items: T[], index: number) {
  return items.filter((_, i) => i !== index)
}
