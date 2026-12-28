import { useState } from 'react'
import { knownTimezone } from './organization'
import { wallInput, wallTimes } from './ops-model'
import { opsText } from './ops-text'
import { useText } from './locale'
import { InputField, SelectField } from './service-common'

export function Zone({
  label,
  value,
  onChange,
}: {
  label?: string
  value: string
  onChange: (value: string) => void
}) {
  const t = useText(opsText)
  return (
    <InputField
      label={label ?? t('zone')}
      value={value}
      onChange={onChange}
      hint={knownTimezone(value) ? undefined : t('invalidZone')}
      required
      maxLength={160}
      placeholder="Europe/Moscow"
    />
  )
}
export function useWallTime(zone: string, instant?: string) {
  const [value, setValue] = useState(() => (instant ? wallInput(instant, zone) : ''))
  const [choice, choose] = useState(instant ?? '')
  const instants = wallTimes(value, zone)
  const utc = instants.length === 1 ? instants[0] : instants.find((time) => time === choice)
  function change(next: string) {
    setValue(next)
    choose('')
  }
  return { value, change, choose, utc, instants, zone }
}
export function OpsDateField({
  field,
  label,
  optional = false,
}: {
  field: ReturnType<typeof useWallTime>
  label: string
  optional?: boolean
}) {
  const t = useText(opsText)
  const { value, change, choose, utc, instants, zone } = field
  const invalid = !!value && knownTimezone(zone) && !instants.length
  return (
    <div className="ops-moment">
      <label className="field">
        {label}
        <input
          className="control"
          required={!optional}
          type="datetime-local"
          value={value}
          aria-label={label}
          step={value.includes('.') ? '0.001' : '1'}
          aria-invalid={invalid}
          onChange={(e) => change(e.target.value)}
        />
        {invalid && (
          <span className="field-hint" role="alert">
            {t('skipped')}
          </span>
        )}
      </label>
      {instants.length > 1 && (
        <SelectField
          label={label + ' · UTC'}
          required
          value={utc ?? ''}
          onChange={choose}
          hint={t('repeated')}
        >
          <option value="">{t('pick')}</option>
          {instants.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </SelectField>
      )}
    </div>
  )
}
