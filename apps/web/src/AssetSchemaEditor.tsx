import { Plus, Trash2, WandSparkles } from 'lucide-react'
import { useState } from 'react'
import type { AssetSchema, AssetSchemaInput, AssetKind } from '../../../packages/contracts/src/assets.js'
import { assetKinds, assetStates } from '../../../packages/contracts/src/asset-options.js'
import { common, useText } from './locale'
import { assetText } from './asset-text'
import { assetSchemaProblem, listTokens } from './asset-model'
import { CheckField, InputField, SelectField, replaced, removed } from './service-common'
import { useCommand, useInvalidate } from './work-context'
import { Cancel, Dialog, Problem, Submit } from './ui'

type TypeInput = AssetSchemaInput['types'][number]
type Field = Omit<TypeInput['attributes'][number], 'options'> & { choices: string }
type Draft = { name: string; key: string; statuses: string; attributes: Field[] }
function newField(): Field {
  return {
    name: '',
    key: '',
    kind: 'TEXT',
    choices: '',
    restricted: false,
    required: false,
    is_unique: false,
  }
}
function newType(): Draft {
  return { name: '', key: '', statuses: 'AVAILABLE', attributes: [] }
}
function schemaDraft(schema?: AssetSchema): Draft[] {
  return (
    schema?.types.map((row) => ({
      name: row.name,
      key: row.key,
      statuses: row.statuses.join(', '),
      attributes: row.attributes.map((field) => ({
        key: field.key,
        name: field.name,
        kind: field.kind,
        restricted: field.restricted,
        required: field.required,
        is_unique: field.is_unique,
        choices: field.options.join('\n'),
      })),
    })) ?? [newType()]
  )
}
function definition(row: Draft): TypeInput {
  return {
    name: row.name.trim(),
    key: row.key.trim(),
    statuses: listTokens(row.statuses),
    attributes: row.attributes.map(({ choices, ...field }) => ({
      ...field,
      name: field.name.trim(),
      key: field.key.trim(),
      options: field.kind === 'ENUM' ? listTokens(choices, true) : [],
    })),
  }
}

function FieldEditor({
  index,
  item,
  onChange,
  remove,
}: {
  index: number
  item: Field
  onChange: (item: Field) => void
  remove: () => void
}) {
  const t = useText(assetText)
  const patch = (value: Partial<Field>) => onChange({ ...item, ...value })
  return (
    <fieldset className="svc-group asset-field">
      <legend>
        {t('attributes')} · {index + 1}
      </legend>
      <div className="asset-grid">
        <InputField
          label={t('attrName')}
          value={item.name}
          onChange={(name) => patch({ name })}
          required
          maxLength={160}
        />
        <InputField
          label={t('attrKey')}
          value={item.key}
          onChange={(key) => patch({ key })}
          required
          maxLength={63}
        />
        <SelectField
          label={t('attrKind')}
          value={item.kind}
          onChange={(kind) => patch({ kind: kind as AssetKind })}
        >
          {assetKinds.map((value) => (
            <option key={value} value={value}>
              {t(value)}
            </option>
          ))}
        </SelectField>
      </div>
      {item.kind === 'ENUM' && (
        <label className="field">
          {t('attrOptions')}
          <textarea
            className="control"
            required
            rows={3}
            value={item.choices}
            onChange={(e) => patch({ choices: e.target.value })}
          />
          <span className="field-hint">{t('optionHint')}</span>
        </label>
      )}
      <div className="svc-between">
        <div className="svc-line">
          <CheckField
            checked={item.required}
            label={t('required')}
            onChange={(required) => patch({ required })}
          />
          <CheckField
            checked={item.is_unique}
            label={t('unique')}
            onChange={(is_unique) => patch({ is_unique })}
          />
          <CheckField
            checked={item.restricted}
            label={t('restricted')}
            onChange={(restricted) => patch({ restricted })}
          />
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={t('attrRemove') + ' · ' + (item.name || index + 1)}
          onClick={remove}
        >
          <Trash2 size={16} aria-hidden />
        </button>
      </div>
    </fieldset>
  )
}

function TypeEditor({
  index,
  item,
  onChange,
  remove,
}: {
  index: number
  item: Draft
  onChange: (item: Draft) => void
  remove?: () => void
}) {
  const t = useText(assetText)
  const patch = (value: Partial<Draft>) => onChange({ ...item, ...value })
  return (
    <fieldset className="svc-group">
      <legend>
        {t('type')} · {index + 1}
      </legend>
      <div className="svc-line">
        <InputField
          label={t('typeName')}
          value={item.name}
          onChange={(name) => patch({ name })}
          required
          maxLength={160}
        />
        <InputField
          label={t('typeKey')}
          value={item.key}
          onChange={(key) => patch({ key })}
          required
          maxLength={63}
        />
      </div>
      <InputField
        label={t('states')}
        value={item.statuses}
        onChange={(statuses) => patch({ statuses })}
        required
        hint={t('statesHint')}
      />
      {item.attributes.map((field, i) => (
        <FieldEditor
          key={i}
          index={i}
          item={field}
          onChange={(next) => patch({ attributes: replaced(item.attributes, i, next) })}
          remove={() => patch({ attributes: removed(item.attributes, i) })}
        />
      ))}
      <div className="svc-between">
        <button
          type="button"
          className="button"
          disabled={item.attributes.length >= 100}
          onClick={() => patch({ attributes: [...item.attributes, newField()] })}
        >
          <Plus size={15} aria-hidden />
          {t('attrAdd')}
        </button>
        {remove && (
          <button type="button" className="button" onClick={remove}>
            <Trash2 size={15} aria-hidden />
            {t('removeType')}
          </button>
        )}
      </div>
    </fieldset>
  )
}

type Props = { projectId: string; schema?: AssetSchema; select: (id: string) => void; close: () => void }
export default function AssetSchemaEditor({ projectId, schema, select, close }: Props) {
  const t = useText(assetText),
    base = useText(common)
  const refresh = useInvalidate()
  const [name, setName] = useState(schema?.name ?? '')
  const [key, setKey] = useState(schema?.key ?? '')
  const [kinds, setKinds] = useState(schema?.link_kinds.join(', ') ?? '')
  const [types, setTypes] = useState(() => schemaDraft(schema))
  const [edited, change] = useState(!!schema)
  function preset() {
    setName(t('hardware'))
    setKey('IT')
    setKinds('USES')
    setTypes([
      {
        name: t('laptop'),
        key: 'Laptop',
        statuses: assetStates.join(', '),
        attributes: [
          { ...newField(), name: t('serial'), key: 'serial_number', is_unique: true, required: true },
          { ...newField(), name: t('memory'), key: 'ram_gb', kind: 'NUMBER' },
        ],
      },
    ])
    change(true)
  }
  const body: AssetSchemaInput = {
    project_id: projectId,
    name: name.trim(),
    key: key.trim(),
    link_kinds: listTokens(kinds),
    types: types.map(definition),
  }
  const issue = assetSchemaProblem(body)
  const save = useCommand<AssetSchema>(async (value) => {
    await refresh('/asset-schemas', '/assets')
    close()
    select(value.id)
  })
  return (
    <Dialog size="wide" title={t(schema ? 'editSchema' : 'addSchema')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onChange={() => change(true)}
        onSubmit={(event) => {
          event.preventDefault()
          if (!issue && !save.isPending)
            save.mutate({
              path: '/asset-schemas' + (schema ? '/' + schema.id : ''),
              options: { method: schema ? 'PUT' : 'POST', version: schema?.version, body },
            })
        }}
      >
        {!edited && (
          <button type="button" className="button" onClick={preset}>
            <WandSparkles size={16} aria-hidden />
            {t('preset')}
          </button>
        )}
        <div className="svc-line">
          <InputField
            label={t('schemaName')}
            required
            focus
            value={name}
            onChange={setName}
            maxLength={160}
          />
          <InputField label={t('schemaKey')} required value={key} onChange={setKey} maxLength={63} />
        </div>
        <p className="field-hint">{t('keyHint')}</p>
        <InputField label={t('schemaLinks')} value={kinds} onChange={setKinds} hint={t('linksHint')} />
        {types.map((row, index) => (
          <TypeEditor
            key={index}
            index={index}
            item={row}
            onChange={(next) => setTypes(replaced(types, index, next))}
            remove={types.length === 1 ? undefined : () => setTypes(removed(types, index))}
          />
        ))}
        <button
          className="button"
          type="button"
          disabled={types.length >= 100}
          onClick={() => {
            setTypes([...types, newType()])
            change(true)
          }}
        >
          <Plus size={15} aria-hidden />
          {t('addType')}
        </button>
        {edited && issue && (
          <p className="asset-warning" role="status">
            {t(issue)}
          </p>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!!issue}>
            {base('save')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
