import { useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import type {
  DiscoveryConfig,
  DiscoveryGrant,
  DiscoverySettings as Settings,
  IdeaField,
} from '../../../packages/contracts/src/discovery.js'
import type { ProjectDetail, Person } from '../../../packages/contracts/src/types.js'
import { fieldKinds } from '../../../packages/contracts/src/discovery-options.js'
import { useText } from './locale'
import { useCommand, usePages, useSite, useRefreshAccess } from './work-context'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { InputField, SelectField, CheckField } from './service-common'
import { discoveryText } from './discovery-text'
import { settingsPath } from './discovery-model'
import { SaveProblem } from './DiscoveryControls'

function FieldRow({
  field,
  change,
  remove,
}: {
  field: IdeaField
  change: (patch: Partial<IdeaField>) => void
  remove: () => void
}) {
  const t = useText(discoveryText)
  return (
    <div className="svc-stack bordered">
      <div className="grid-pair">
        <label className="field">
          {t('fieldKey')}
          <input
            className="control"
            required
            maxLength={40}
            pattern="[a-z][a-z0-9_]*"
            value={field.key}
            placeholder="region"
            onChange={(e) => change({ key: e.target.value })}
          />
        </label>
        <InputField
          label={t('name')}
          value={field.name}
          onChange={(name) => change({ name })}
          required
          maxLength={120}
        />
      </div>
      <div className="svc-line">
        <SelectField
          label={t('fieldKind')}
          value={field.kind}
          onChange={(raw) => change({ kind: raw as IdeaField['kind'], options: [] })}
        >
          {fieldKinds.map((kind) => (
            <option key={kind} value={kind}>
              {t(kind === 'DATE' ? 'dateKind' : kind)}
            </option>
          ))}
        </SelectField>
        <CheckField
          label={t('required')}
          checked={field.required}
          onChange={(required) => change({ required })}
        />
        <button type="button" className="button compact" onClick={remove}>
          <X size={15} aria-hidden />
          {t('remove')}
        </button>
      </div>
      {field.kind === 'CHOICE' && (
        <label className="field">
          {t('options')}
          <textarea
            className="control"
            rows={3}
            required
            value={field.options.join('\n')}
            onChange={(e) => change({ options: e.target.value.split('\n') })}
          />
        </label>
      )}
    </div>
  )
}

function Grants({
  project,
  grants,
  update,
}: {
  project: ProjectDetail
  grants: DiscoveryGrant[]
  update: (values: DiscoveryGrant[]) => void
}) {
  const t = useText(discoveryText)
  const members = usePages<Person>(settingsPath(project.id) + '/members?limit=100')
  const [selected, choose] = useState('')
  const people = new Map([...project.members, ...members.items].map((person) => [person.id, person.name]))
  const available = members.items.filter((user) => !grants.some((grant) => grant.user_id === user.id))
  function change(user: string, values: Partial<DiscoveryGrant>) {
    update(grants.map((row) => (row.user_id === user ? { ...row, ...values } : row)))
  }
  return (
    <fieldset className="svc-group">
      <legend>{t('grants')}</legend>
      <p className="small muted">{t('grantHint')}</p>
      {grants.map((g) => (
        <div key={g.user_id} className="svc-stack bordered">
          <div className="svc-between">
            <strong>{people.get(g.user_id) ?? t('unavailable')}</strong>
            <button
              className="button compact"
              type="button"
              onClick={() => update(grants.filter((row) => row.user_id !== g.user_id))}
            >
              {t('remove')}
            </button>
          </div>
          <div className="svc-line">
            <SelectField
              label={t('role') + ' · ' + (people.get(g.user_id) ?? t('unavailable'))}
              value={g.role}
              onChange={(role) =>
                change(g.user_id, { role: role as DiscoveryGrant['role'], allow_create: false })
              }
            >
              <option value="CREATOR">{t('CREATOR')}</option>
              <option value="CONTRIBUTOR">{t('CONTRIBUTOR')}</option>
            </SelectField>
            {g.role === 'CONTRIBUTOR' && (
              <CheckField
                label={t('allowCreate')}
                checked={g.allow_create}
                onChange={(allow_create) => change(g.user_id, { allow_create })}
              />
            )}
          </div>
        </div>
      ))}
      <div className="svc-line idea-baseline">
        <SelectField label={t('member')} value={selected} onChange={choose}>
          <option value="">{t('choose')}</option>
          {available.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </SelectField>
        <button
          type="button"
          className="button"
          disabled={!available.some((m) => m.id === selected)}
          onClick={() => {
            update([...grants, { user_id: selected, role: 'CONTRIBUTOR', allow_create: false }])
            choose('')
          }}
        >
          <Plus size={16} aria-hidden />
          {t('grant')}
        </button>
      </div>
      {members.isError && <Problem reason={members.error} />}
      <More list={members} />
    </fieldset>
  )
}

export default function DiscoverySettings({
  config,
  project,
  close,
}: {
  config: DiscoveryConfig
  project: ProjectDetail
  close: () => void
}) {
  const t = useText(discoveryText)
  const { notify } = useSite()
  const refresh = useRefreshAccess()
  const [types, setTypes] = useState<Settings['types']>(config.types)
  const [fields, setFields] = useState(config.fields)
  const [grants, setGrants] = useState(config.grants)
  const save = useCommand(async () => {
    close()
    notify(t('saved'))
    await refresh()
  })
  function submit(event: FormEvent) {
    event.preventDefault()
    if (save.isPending) return
    const body: Settings = {
      types,
      grants,
      fields: fields.map((f) => ({ ...f, options: f.options.map((s) => s.trim()).filter(Boolean) })),
    }
    save.mutate({ path: settingsPath(project.id), options: { method: 'PUT', body, version: config.version } })
  }
  return (
    <Dialog title={t('settings')} size="wide" onClose={close} busy={save.isPending}>
      <form className="dialog-form svc-form" onSubmit={submit}>
        <fieldset className="svc-group">
          <legend>{t('types')}</legend>
          {types.map((type, i) => (
            <div className="svc-line" key={type.id ?? i}>
              <InputField
                label={t('type') + ' ' + (i + 1)}
                value={type.name}
                required
                maxLength={120}
                onChange={(name) => setTypes(types.map((row, j) => (i === j ? { ...row, name } : row)))}
              />
              {type.id ? (
                <CheckField
                  label={t('active')}
                  checked={type.active}
                  onChange={(active) => setTypes(types.map((row, j) => (i === j ? { ...row, active } : row)))}
                />
              ) : (
                <button
                  type="button"
                  className="button compact"
                  onClick={() => setTypes(types.filter((_, j) => i !== j))}
                >
                  {t('remove')}
                </button>
              )}
            </div>
          ))}
          <button
            className="button"
            type="button"
            disabled={types.length >= 100}
            onClick={() => setTypes([...types, { name: '', active: true }])}
          >
            <Plus size={16} aria-hidden />
            {t('newType')}
          </button>
        </fieldset>
        <fieldset className="svc-group">
          <legend>{t('additional')}</legend>
          <p className="small muted">{t('schemaNotice')}</p>
          {fields.map((field, i) => (
            <FieldRow
              key={i}
              field={field}
              change={(patch) => setFields(fields.map((f, j) => (i === j ? { ...f, ...patch } : f)))}
              remove={() => setFields(fields.filter((_, j) => i !== j))}
            />
          ))}
          <button
            className="button"
            type="button"
            disabled={fields.length >= 50}
            onClick={() =>
              setFields([...fields, { key: '', name: '', required: false, kind: 'TEXT', options: [] }])
            }
          >
            <Plus size={16} aria-hidden />
            {t('newField')}
          </button>
        </fieldset>
        <Grants project={project} grants={grants} update={setGrants} />
        {save.isError && <SaveProblem error={save.error} />}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!types.some((type) => type.active)}>
            {t('save')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
