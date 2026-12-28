import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Minus, Plus } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { FieldDefinition } from '../../../packages/contracts/src/fields.js'
import type { Connection } from '../../../packages/contracts/src/integrations.js'
import type {
  RuleCondition,
  RuleDraft,
  RuleNode,
  RuleTrigger,
  RuleScope,
} from '../../../packages/contracts/src/rules.js'
import type { Person, ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { SchemeView } from '../../../packages/contracts/src/workflows.js'
import { Loading } from './frame'
import { useLocale, useText } from './locale'
import { canManageTeam, knownTimezone } from './organization'
import { useCatalogLabel, useProjects } from './project-context'
import { FeatureGate, useFeature } from './features'
import { conditionOf, events } from './rule-model'
import { ruleText } from './rule-text'
import { More, Problem } from './ui'
import { usePages, useSite } from './work-context'

type Term = keyof typeof ruleText
type Props<T> = { value: T; set: (value: T) => void }
type Project = { project: ProjectDetail }
type FieldValue = Extract<RuleNode, { kind: 'edit' }>['value']

export function Choice<T extends Term>({
  label,
  items,
  value,
  set,
}: { label: Term; items: readonly T[] } & Props<T>) {
  const t = useText(ruleText)
  return (
    <label className="field">
      {t(label)}
      <select className="control" value={value} onChange={(event) => set(event.target.value as T)}>
        {items.map((id) => (
          <option key={id} value={id}>
            {t(id)}
          </option>
        ))}
      </select>
    </label>
  )
}

export function PersonChoice({
  label,
  value,
  set,
  people,
  empty,
}: { label: Term; people: Person[]; empty: Term } & Props<string>) {
  const t = useText(ruleText)
  return (
    <label className="field">
      {t(label)}
      <select className="control" value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{t(empty)}</option>
        {value && !people.some((p) => p.id === value) && (
          <option value={value} disabled>
            {t('unknown')}
          </option>
        )}
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  )
}

export function ClockFields({ value, set }: Props<{ time: string; time_zone: string }>) {
  const t = useText(ruleText)
  const valid = knownTimezone(value.time_zone)
  return (
    <div className="grid-pair">
      <label className="field">
        {t('clock')}
        <input
          className="control"
          type="time"
          value={value.time}
          onChange={(e) => set({ ...value, time: e.target.value })}
        />
      </label>
      <label className="field">
        {t('zone')}
        <input
          className="control"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!valid}
          value={value.time_zone}
          onChange={(e) => set({ ...value, time_zone: e.target.value })}
        />
        {!valid && <span className="field-error">{t('invalidZone')}</span>}
      </label>
    </div>
  )
}

export function TriggerFields({ value, set }: Props<RuleTrigger>) {
  const integrations = useFeature('INTEGRATIONS')
  const {
    session: { user },
  } = useSite()
  const t = useText(ruleText)
  const { locale } = useLocale()
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  return (
    <>
      <Choice
        label="event"
        items={events.filter(
          (event) =>
            integrations ||
            value.event === event ||
            !['webhook.received', 'delivery.received'].includes(event),
        )}
        value={value.event}
        set={(event) =>
          set(
            event === 'schedule'
              ? { event, jql: 'statusCategory != Done', days: [1], time: '09:00', time_zone: user.timezone }
              : { event },
          )
        }
      />
      {value.event === 'schedule' && (
        <>
          <ClockFields value={value} set={(clock) => set({ ...value, ...clock })} />
          <fieldset className="rule-days">
            <legend>{t('weekdays')}</legend>
            {[1, 2, 3, 4, 5, 6, 7].map((day) => (
              <label key={day}>
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={value.days.includes(day)}
                  onChange={(e) =>
                    set({
                      ...value,
                      days: e.target.checked
                        ? [...value.days, day].sort()
                        : value.days.filter((d) => d !== day),
                    })
                  }
                />
                <span>{weekday.format(Date.UTC(2027, 0, 3 + day))}</span>
              </label>
            ))}
          </fieldset>
          <label className="field">
            {t('scheduledIssues')}
            <textarea
              className="control rule-jql"
              rows={2}
              maxLength={5000}
              spellCheck={false}
              value={value.jql}
              onChange={(e) => set({ ...value, jql: e.target.value })}
            />
          </label>
        </>
      )}
    </>
  )
}
export function ScopeFields({ project, value, set, owner }: Project & Props<RuleDraft> & { owner: string }) {
  const {
    session: { user },
    tenant,
  } = useSite()
  const projects = useProjects()
  const t = useText(ruleText)
  const admin = canManageTeam(tenant.role)
  const { scope } = value
  const local = scope.kind === 'PROJECT'
  const people = project.members
  function switchScope(kind: RuleScope['kind']) {
    const scope: RuleScope =
      kind === 'PROJECT'
        ? { kind, project_id: project.id }
        : kind === 'PROJECT_SET'
          ? { kind, project_ids: [project.id] }
          : { kind }
    set({
      ...value,
      scope,
      scope_confirmed: false,
      actor_id: kind === 'PROJECT' ? value.actor_id : value.actor_id || user.id,
    })
  }
  return (
    <details className="rule-advanced" open={!local || !!value.allow_chaining || !!value.actor_id}>
      <summary>
        <ChevronRight size={15} aria-hidden />
        {t('advanced')}
      </summary>
      <div className="rule-fields">
        <div className="small">
          {t('owner')} ·{' '}
          <strong>
            {user.id === owner ? user.name : (people.find((p) => p.id === owner)?.name ?? t('unknown'))}
          </strong>
        </div>
        <div className="grid-pair">
          {admin ? (
            <Choice
              label="scope"
              value={scope.kind}
              items={['PROJECT', 'PROJECT_SET', 'TENANT']}
              set={switchScope}
            />
          ) : (
            <div className="field">
              {t('scope')}
              <span>{t(scope.kind)}</span>
            </div>
          )}
          <PersonChoice
            label="actor"
            people={admin ? people : [user]}
            empty={local ? 'serviceActor' : 'missingActor'}
            value={value.actor_id ?? ''}
            set={(id) => set({ ...value, actor_id: id || null, scope_confirmed: false })}
          />
        </div>
        <p className="field-hint">{t('actorHint')}</p>
        {scope.kind === 'PROJECT_SET' && (
          <>
            <div className="rule-checks">
              {projects.items
                .filter((p) => !p.archived_at)
                .map((p) => (
                  <label className="check" key={p.id}>
                    <input
                      type="checkbox"
                      checked={scope.project_ids.includes(p.id)}
                      disabled={
                        p.id === project.id ||
                        !admin ||
                        (!scope.project_ids.includes(p.id) && scope.project_ids.length >= 100)
                      }
                      onChange={(e) =>
                        set({
                          ...value,
                          scope_confirmed: false,
                          scope: {
                            kind: 'PROJECT_SET',
                            project_ids: e.target.checked
                              ? [...scope.project_ids, p.id]
                              : scope.project_ids.filter((id) => id !== p.id),
                          },
                        })
                      }
                    />
                    {p.key} · {p.name}
                  </label>
                ))}
            </div>
            {projects.isError && <Problem reason={projects.error} retry={() => void projects.refetch()} />}
            <More list={projects} />
          </>
        )}
        {!local && (
          <label className="check">
            <input
              type="checkbox"
              checked={!!value.scope_confirmed}
              onChange={(e) => set({ ...value, scope_confirmed: e.target.checked })}
            />
            {t('scopeConfirmed')}
          </label>
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={!!value.allow_chaining}
            onChange={(e) => set({ ...value, allow_chaining: e.target.checked })}
          />
          {t('chain')}
        </label>
        <p className="field-hint">{t('chainHint')}</p>
      </div>
    </details>
  )
}
const editable = [
  'summary',
  'description',
  'priority_id',
  'assignee_id',
  'flagged',
  'start_date',
  'due_date',
  'points',
  'original_seconds',
  'remaining_seconds',
] as const
const readable = [...editable, 'status_id', 'type_id', 'id', 'key', 'resolution_id', 'reporter_id'] as const
type Catalog = { project: ProjectDetail; fields: FieldDefinition[] }
const numeric = ['points', 'original_seconds', 'remaining_seconds']

function FieldPick({
  fields,
  read,
  value,
  set,
}: Pick<Catalog, 'fields'> & Props<string> & { read: boolean }) {
  const t = useText(ruleText)
  const system = read ? readable : editable
  const custom = fields.filter((f) => f.active && f.kind !== 'MULTI_SELECT')
  return (
    <label className="field">
      {t('field')}
      <select className="control" value={value} onChange={(e) => set(e.target.value)}>
        {!system.some((key) => key === value) && !custom.some((f) => 'cf_' + f.id === value) && (
          <option value={value} disabled>
            {t('unknown')}
          </option>
        )}
        {system.map((key) => (
          <option value={key} key={key}>
            {t(key)}
          </option>
        ))}
        {custom.map((f) => (
          <option value={'cf_' + f.id} key={f.id}>
            {f.name}
          </option>
        ))}
      </select>
    </label>
  )
}
function initial(field: string, fields: FieldDefinition[]): FieldValue {
  const kind = fields.find((f) => 'cf_' + f.id === field)?.kind
  if (field === 'flagged' || kind === 'CHECKBOX') return true
  return numeric.includes(field) || kind === 'NUMBER' ? 0 : ''
}
function FieldInput({ project, fields, field, value, set }: Catalog & Props<FieldValue> & { field: string }) {
  const t = useText(ruleText)
  const label = useCatalogLabel()
  const custom = fields.find((f) => 'cf_' + f.id === field)
  const catalog =
    field === 'priority_id'
      ? project.priorities
      : field === 'status_id'
        ? project.statuses
        : field === 'resolution_id'
          ? project.resolutions
          : field === 'type_id'
            ? project.types
            : null
  const options =
    catalog?.map((entry) => ({ name: label(entry), id: entry.id })) ??
    (custom?.kind === 'SINGLE_SELECT'
      ? custom.options.filter((o) => o.active)
      : custom?.kind === 'USER' || field === 'assignee_id' || field === 'reporter_id'
        ? project.members
        : null)
  if (options)
    return (
      <label className="field">
        {t('value')}
        <select className="control" value={String(value ?? '')} onChange={(e) => set(e.target.value || null)}>
          <option value="">—</option>
          {value != null && value !== '' && !options.some((o) => o.id === value) && (
            <option value={String(value)}>{String(value)}</option>
          )}
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
    )
  const mode =
    value === null
      ? 'clear'
      : typeof value === 'number'
        ? 'number'
        : typeof value === 'boolean'
          ? 'boolean'
          : 'literal'
  return (
    <div className="rule-fields">
      <Choice
        label="fieldMode"
        value={mode}
        items={['literal', 'number', 'boolean', 'clear'] as const}
        set={(v) => set(v === 'clear' ? null : v === 'number' ? 0 : v === 'boolean' ? true : '')}
      />
      {typeof value === 'boolean' ? (
        <Choice
          label="value"
          value={value ? 'truth' : 'falsehood'}
          items={['truth', 'falsehood'] as const}
          set={(v) => set(v === 'truth')}
        />
      ) : typeof value === 'number' ? (
        <label className="field">
          {t('value')}
          <input
            type="number"
            step="any"
            className="control"
            defaultValue={String(value)}
            onChange={(e) => set(e.target.valueAsNumber)}
          />
        </label>
      ) : typeof value === 'string' ? (
        <TemplateInput label="value" fields={fields} value={value} set={set} />
      ) : null}
    </div>
  )
}
function TestFields({
  value,
  set,
  depth,
  project,
  fields,
}: Catalog & Props<RuleCondition> & { depth: number }) {
  const t = useText(ruleText)
  const terms = ['jql', 'field', 'role', 'related'] as const
  const choices = depth < 5 ? ([...terms, 'and', 'or', 'not'] as const) : terms
  return (
    <div className="rule-fields">
      <Choice label="predicate" items={choices} value={value.kind} set={(kind) => set(conditionOf(kind))} />
      {'items' in value && (
        <>
          {value.items.map((item, i) => (
            <div className="rule-condition" key={i}>
              <TestFields
                value={item}
                depth={depth + 1}
                project={project}
                fields={fields}
                set={(next) => set({ ...value, items: value.items.map((v, j) => (j === i ? next : v)) })}
              />
              {value.items.length > 1 && (
                <button
                  type="button"
                  className="button plain compact"
                  onClick={() => set({ ...value, items: value.items.filter((_, j) => j !== i) })}
                >
                  <Minus size={14} aria-hidden />
                  {t('removeCondition')}
                </button>
              )}
            </div>
          ))}
          {value.kind !== 'not' && value.items.length < 50 && (
            <button
              type="button"
              className="button compact"
              onClick={() => set({ ...value, items: [...value.items, conditionOf('jql')] })}
            >
              <Plus size={14} aria-hidden />
              {t('addCondition')}
            </button>
          )}
        </>
      )}
      {value.kind === 'field' && (
        <>
          <FieldPick
            value={value.field}
            set={(field) =>
              set({
                ...value,
                field,
                value: ['EMPTY', 'NOT_EMPTY'].includes(value.operator) ? undefined : initial(field, fields),
              })
            }
            fields={fields}
            read={true}
          />
          <Choice
            label="operator"
            items={['EQ', 'NE', 'GT', 'LT', 'EMPTY', 'NOT_EMPTY']}
            value={value.operator}
            set={(operator) =>
              set({
                ...value,
                operator,
                value:
                  operator === 'EMPTY' || operator === 'NOT_EMPTY'
                    ? undefined
                    : (value.value ?? initial(value.field, fields)),
              })
            }
          />
          {!['EMPTY', 'NOT_EMPTY'].includes(value.operator) && (
            <FieldInput
              key={value.field}
              project={project}
              fields={fields}
              field={value.field}
              value={value.value === undefined ? '' : value.value}
              set={(v) => set({ ...value, value: v })}
            />
          )}
        </>
      )}
      {value.kind === 'role' && (
        <>
          <Choice
            label="subject"
            items={['ASSIGNEE', 'REPORTER', 'ACTOR']}
            value={value.subject}
            set={(subject) => set({ ...value, subject })}
          />
          <Choice
            label="role"
            items={['project_admin', 'member', 'viewer', 'guest', 'agent']}
            value={value.role}
            set={(role) => set({ ...value, role })}
          />
        </>
      )}
      {value.kind === 'related' && (
        <Choice
          label="target"
          items={['PARENT', 'CHILDREN', 'LINKS']}
          value={value.target}
          set={(target) => set({ ...value, target })}
        />
      )}
      {'jql' in value && (
        <label className="field">
          {t('jql')}
          <textarea
            className="control rule-jql"
            spellCheck={false}
            rows={3}
            maxLength={5000}
            value={value.jql}
            onChange={(e) => set({ ...value, jql: e.target.value })}
          />
        </label>
      )}
    </div>
  )
}
function TemplateInput({
  label,
  fields,
  value,
  set,
  max = 30000,
}: Props<string> & { label: Term; fields: FieldDefinition[]; max?: number }) {
  const t = useText(ruleText)
  const text = useRef<HTMLTextAreaElement>(null)
  const variables = [
    'issue.key',
    'triggerIssue.key',
    'triggerIssue.summary',
    'issue.id',
    'issue.assignee',
    'issue.due_date',
    'issue.due_date.plusDays(2)',
    'issue.due_date.format(DD.MM.YYYY)',
    'issue.children.length',
    'issue.links.length',
    'issue.summary',
  ]
  function insert(name: string) {
    const ref = text.current
    if (!ref || !name) return
    const token = '{{' + name + '}}',
      end = ref.selectionStart + token.length
    const next = value.slice(0, ref.selectionStart) + token + value.slice(ref.selectionEnd)
    if (next.length > max) return
    set(next)
    requestAnimationFrame(() => {
      ref.focus()
      ref.setSelectionRange(end, end)
    })
  }
  return (
    <div>
      <label className="field">
        {t(label)}
        <textarea
          className="control"
          ref={text}
          value={value}
          rows={3}
          maxLength={max}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <select
        aria-label={t('variables')}
        className="control rule-var"
        value=""
        onChange={(e) => insert(e.target.value)}
      >
        <option value="">{t('insertVar')}</option>
        {variables.map((v) => (
          <option value={v} key={v}>
            {'{{' + v + '}}'}
          </option>
        ))}
        {fields
          .filter((f) => f.active)
          .map((f) => (
            <option key={f.id} value={'issue.cf_' + f.id}>
              {f.name}
            </option>
          ))}
      </select>
    </div>
  )
}
function TransitionField({
  project,
  value,
  set,
}: Project & Props<Extract<RuleNode, { kind: 'transition' }>>) {
  const { api, key } = useSite()
  const t = useText(ruleText)
  const label = useCatalogLabel()
  const path = '/schemes/' + project.scheme_id + '?project_id=' + project.id
  const query = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<SchemeView>(path, { signal }),
    enabled: project.permissions.includes('project.configure'),
  })
  const active = 'transition_code' in value ? value.transition_code : value.transition_id
  function choose(code: string) {
    const { id, kind, next, resolution_id } = value
    set({ id, kind, next, resolution_id, transition_code: code })
  }
  return (
    <>
      <label className="field">
        {t('transitionCode')}
        {query.data ? (
          <select className="control" value={active} onChange={(e) => choose(e.target.value)}>
            <option value="">—</option>
            {active && !query.data.graph.transitions.some((t) => t.code === active) && (
              <option value={active}>{active}</option>
            )}
            {query.data.graph.transitions.map((arc) => (
              <option key={arc.code} value={arc.code}>
                {label(arc)} · {arc.code}
              </option>
            ))}
          </select>
        ) : (
          <input className="control" value={active} onChange={(e) => choose(e.target.value)} />
        )}
      </label>
      <label className="field">
        {t('resolution_id')}
        <select
          className="control"
          value={value.resolution_id ?? ''}
          onChange={(e) => set({ ...value, resolution_id: e.target.value || undefined })}
        >
          <option value="">{t('noResolution')}</option>
          {project.resolutions.map((r) => (
            <option key={r.id} value={r.id}>
              {label(r)}
            </option>
          ))}
        </select>
      </label>
    </>
  )
}
function ConnectionField({ value, set }: Props<string>) {
  const { path, tenant } = useSite(),
    admin = canManageTeam(tenant.role)
  const t = useText(ruleText)
  const list = usePages<Connection>('/connections?limit=100', admin)
  const active = list.items.filter((c) => c.state === 'ACTIVE' && c.scopes.includes('send'))
  if (!admin)
    return (
      <label className="field">
        {t('connection')}
        <input className="control" value={value} onChange={(e) => set(e.target.value)} />
      </label>
    )
  return (
    <>
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : (
        <>
          <label className="field">
            {t('connection')}
            <select className="control" value={value} onChange={(e) => set(e.target.value)}>
              <option value="">—</option>
              {active.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {!active.length && (
            <p className="small">
              {t('connectionMissing')}{' '}
              <Link target="_blank" rel="noopener" to={path('/admin/integrations')}>
                {t('configure')}
              </Link>
            </p>
          )}
          <More list={list} />
        </>
      )}
    </>
  )
}
function CreateFields({
  value,
  set,
  project,
  fields,
}: Catalog & Props<Extract<RuleNode, { kind: 'create' }>>) {
  const t = useText(ruleText),
    label = useCatalogLabel()
  return (
    <>
      <label className="field">
        {t('type_id')}
        <select
          className="control"
          value={value.type_id}
          onChange={(e) => set({ ...value, type_id: e.target.value })}
        >
          <option value="">—</option>
          {project.types
            .filter((type) => type.level >= 0)
            .map((type) => (
              <option key={type.id} value={type.id}>
                {label(type)}
              </option>
            ))}
        </select>
      </label>
      <TemplateInput
        label="summary"
        fields={fields}
        value={value.summary}
        max={255}
        set={(summary) => set({ ...value, summary })}
      />
    </>
  )
}
export function NodeFields({ project, value, set }: Project & Props<RuleNode>) {
  const list = usePages<FieldDefinition>(
    '/projects/' + project.id + '/fields?limit=50',
    project.permissions.includes('project.configure'),
  )
  const fields = list.items
  const { kind, id } = value
  let body: ReactNode
  switch (value.kind) {
    case 'condition': {
      const { yes, no } = value
      const condition = 'condition' in value ? value.condition : { kind: 'jql' as const, jql: value.jql }
      body = (
        <TestFields
          value={condition}
          depth={0}
          project={project}
          fields={fields}
          set={(c) =>
            set(
              c.kind === 'jql'
                ? { kind: 'condition', id, yes, no, jql: c.jql }
                : { kind: 'condition', id, yes, no, condition: c },
            )
          }
        />
      )
      break
    }
    case 'branch':
      body = (
        <Choice
          label="target"
          items={['PARENT', 'CHILDREN', 'LINKS']}
          value={value.target}
          set={(target) => set({ ...value, target })}
        />
      )
      break
    case 'assign':
      body = (
        <PersonChoice
          label="assignee_id"
          value={value.user_id ?? ''}
          empty="unassigned"
          people={project.members.filter((m) => m.assignable)}
          set={(user_id) => set({ ...value, user_id: user_id || null })}
        />
      )
      break
    case 'notify':
    case 'http':
    case 'comment':
      body = (
        <>
          {value.kind === 'comment' && (
            <Choice
              label="visibility"
              value={value.visibility}
              items={['SHARED', 'INTERNAL']}
              set={(visibility) => set({ ...value, visibility })}
            />
          )}
          {value.kind === 'notify' && (
            <PersonChoice
              label="notifyWho"
              people={project.members}
              value={value.user_id ?? ''}
              set={(user_id) => set({ ...value, user_id: user_id || undefined })}
              empty="assignee_id"
            />
          )}
          {value.kind === 'http' && (
            <FeatureGate module="INTEGRATIONS" route>
              <ConnectionField
                value={value.connection_id}
                set={(connection_id) => set({ ...value, connection_id })}
              />
            </FeatureGate>
          )}
          <TemplateInput
            label="body"
            fields={fields}
            value={value.body}
            set={(body) => set({ ...value, body })}
            max={kind === 'notify' ? 2000 : 30000}
          />
        </>
      )
      break
    case 'edit':
      body = (
        <>
          <FieldPick
            value={value.field}
            fields={fields}
            read={false}
            set={(field) => set({ ...value, field, value: initial(field, fields) })}
          />
          <FieldInput
            project={project}
            fields={fields}
            field={value.field}
            key={value.field}
            value={value.value}
            set={(v) => set({ ...value, value: v })}
          />
        </>
      )
      break
    case 'create':
      body = <CreateFields project={project} fields={fields} value={value} set={set} />
      break
    case 'transition':
      body = <TransitionField project={project} value={value} set={set} />
      break
  }
  return (
    <div className="rule-fields">
      {body}
      <More list={list} />
    </div>
  )
}
