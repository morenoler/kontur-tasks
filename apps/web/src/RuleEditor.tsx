import { useQuery } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Bell,
  CalendarDays,
  Check,
  ChevronRight,
  CircleCheck,
  CirclePlus,
  ExternalLink,
  GitBranch,
  ListTree,
  MessageSquare,
  PencilLine,
  Plus,
  Save,
  Send,
  Trash2,
  UserRound,
  Workflow,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type { RuleDetail, RuleDraft, RuleNode } from '../../../packages/contracts/src/rules.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { failure } from './identity'
import { common, useLocale, useText } from './locale'
import { knownTimezone } from './organization'
import { NodeFields, ScopeFields, TriggerFields } from './RuleFields'
import {
  analyse,
  draftOf,
  insertNode,
  kinds,
  newNode,
  ports,
  ready,
  removeNode,
  starter,
  swapWithNext,
  target,
  templates,
  type Placement,
  type Template,
} from './rule-model'
import { useFeature } from './features'
import { ruleText } from './rule-text'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, useInvalidate, useRefreshAccess, useSite } from './work-context'
import './styles/rules.css'

type RuleProps = { project: ProjectDetail; rule?: RuleDetail; close: () => void }
const icons: Record<RuleNode['kind'], LucideIcon> = {
  comment: MessageSquare,
  branch: ListTree,
  condition: GitBranch,
  assign: UserRound,
  create: CirclePlus,
  transition: ArrowUpRight,
  notify: Bell,
  http: Send,
  edit: PencilLine,
}
const presetIcons = { blank: Plus, defect: GitBranch, deadline: CalendarDays }
const hints = { blank: 'blankHint', defect: 'defectHint', deadline: 'deadlineHint' } as const
function StepPicker({ close, choose }: { close: () => void; choose: (kind: RuleNode['kind']) => void }) {
  const t = useText(ruleText)
  const integrations = useFeature('INTEGRATIONS')
  return (
    <Dialog title={t('addStep')} onClose={close}>
      <div className="rule-choices">
        {kinds
          .filter((kind) => kind !== 'http' || integrations)
          .map((kind, i) => {
            const Icon = icons[kind]
            return (
              <button
                data-focus={i === 0 ? true : undefined}
                type="button"
                className={'rule-choice node-' + kind}
                key={kind}
                onClick={() => choose(kind)}
              >
                <span className="rule-icon">
                  <Icon size={16} aria-hidden />
                </span>
                {t(kind)}
              </button>
            )
          })}
      </div>
    </Dialog>
  )
}
function DeleteStep({
  node,
  graph,
  close,
  apply,
}: {
  node: RuleNode
  graph: RuleNode[]
  close: () => void
  apply: (next: RuleNode[]) => void
}) {
  const t = useText(ruleText),
    base = useText(common)
  const [keep, setKeep] = useState<'yes' | 'no'>(node.kind === 'condition' && !node.yes ? 'no' : 'yes')
  const after = removeNode(graph, node.id, keep)
  return (
    <Dialog title={t('remove')} size="small" onClose={close}>
      <div className="dialog-form">
        <strong>
          {t(node.kind)} · {node.id}
        </strong>
        {node.kind === 'condition' && (
          <label className="field">
            {t('keep')}
            <select
              className="control"
              value={keep}
              onChange={(e) => setKeep(e.target.value === 'yes' ? 'yes' : 'no')}
            >
              <option value="yes">{t('yes')}</option>
              <option value="no">{t('no')}</option>
            </select>
          </label>
        )}
        <p>
          {t('removedCount')} · {graph.length - after.length}
        </p>
        <footer className="dialog-actions">
          <Cancel onClick={close} />
          <button type="button" className="button danger" onClick={() => apply(after)}>
            {base('delete')}
          </button>
        </footer>
      </div>
    </Dialog>
  )
}
function detail(node: RuleNode, project: ProjectDetail, t: (key: keyof typeof ruleText) => string) {
  switch (node.kind) {
    case 'condition':
      return 'jql' in node ? node.jql : t(node.condition.kind)
    case 'branch':
      return t(node.target)
    case 'edit':
      return node.field + ' → ' + String(node.value ?? '—')
    case 'transition':
      return 'transition_id' in node ? node.transition_id : node.transition_code
    case 'assign':
      return node.user_id
        ? (project.members.find((p) => p.id === node.user_id)?.name ?? t('unknown'))
        : t('unassigned')
    case 'create':
      return node.summary
    case 'notify':
    case 'comment':
    case 'http':
      return node.body
  }
}
function Chain({
  value,
  project,
  selection,
  select,
}: {
  value: RuleDraft
  project: ProjectDetail
  selection?: string
  select?: (id: string) => void
}) {
  const t = useText(ruleText)
  const { rows } = analyse(value.nodes)
  return (
    <div className="rule-chain" aria-label={t('graph')} role="group">
      <div className="rule-chain-trigger">
        <span className="rule-icon">
          <Zap size={17} aria-hidden />
        </span>
        {t(value.trigger.event)}
      </div>
      {rows.map(({ id, from, port, depth, reference }) => {
        const node = value.nodes.find((node) => node.id === id)!,
          Icon = icons[node.kind]
        const text = detail(node, project, t)
        return (
          <div
            key={from + ':' + port}
            className={'rule-entry node-' + node.kind}
            style={{ '--branch': Math.min(depth, 5) } as React.CSSProperties}
          >
            {port !== 'next' && <span className={'rule-case case-' + port}>{t(port)}</span>}
            <button
              type="button"
              className="rule-entry-btn"
              aria-pressed={select ? selection === id : undefined}
              disabled={!select}
              onClick={() => select?.(id)}
            >
              <span className="rule-icon">
                <Icon aria-hidden size={16} />
              </span>
              <span className="rule-caption">
                <span className="truncate">
                  {reference ? t('inspect') : t(node.kind)} · {id}
                </span>
                {text && (
                  <span className="truncate" title={text}>
                    {text}
                  </span>
                )}
              </span>
              {reference ? (
                <ExternalLink aria-hidden size={14} />
              ) : !ready(node) ? (
                <span className="negative" aria-label={t('missingStep')}>
                  !
                </span>
              ) : (
                select && <ChevronRight aria-hidden size={16} />
              )}
            </button>
          </div>
        )
      })}
    </div>
  )
}
export function RuleSnapshot({ rule, project }: { rule: RuleDetail; project: ProjectDetail }) {
  const t = useText(ruleText)
  return (
    <div className="rule-snapshot">
      <div className="rule-between">
        <strong>{rule.name}</strong>
        <span className="badge">
          {t('revision')} {rule.revision}
        </span>
      </div>
      <p>
        {t(rule.scope.kind)} ·{' '}
        {rule.service_actor
          ? t('serviceActor')
          : (project.members.find((m) => m.id === rule.actor_id)?.name ?? t('unknown'))}
      </p>
      <Chain value={rule} project={project} />
    </div>
  )
}
function Graph({
  value,
  set,
  selection,
  select,
  project,
}: {
  value: RuleDraft
  set: (nodes: RuleNode[]) => void
  selection?: string
  select: (id?: string) => void
  project: ProjectDetail
}) {
  const t = useText(ruleText)
  const [adding, add] = useState<Placement>()
  const [remove, deleting] = useState<RuleNode>()
  const { nodes } = value
  const node = nodes.find((n) => n.id === selection) ?? nodes[0]
  const inspector = useRef<HTMLHeadingElement>(null)
  const focusInspector = useRef(false)
  // Focus the new heading during the same commit, after closing the picker.
  // A deferred focus could interrupt someone already typing in the new step.
  useLayoutEffect(() => {
    if (!focusInspector.current) return
    focusInspector.current = false
    inspector.current?.focus()
  })
  function inspect(id?: string) {
    if (id === selection && !adding) inspector.current?.focus()
    else focusInspector.current = true
    select(id)
  }
  function create(kind: RuleNode['kind']) {
    if (!adding) return
    const next = newNode(kind, nodes)
    set(insertNode(nodes, adding.from, adding.port, next))
    add(undefined)
    inspect(next.id)
  }
  const problem = analyse(nodes).error
  const previous = node && nodes.find((n) => n.kind !== 'condition' && n.next === node.id)
  const up = previous ? swapWithNext(nodes, previous.id) : nodes
  const down = node ? swapWithNext(nodes, node.id) : nodes
  const max = nodes.length >= 50
  return (
    <section className="rule-flow">
      <div className="rule-between rule-flow-head">
        <h3>
          <Workflow size={17} aria-hidden />
          {t('graph')}
        </h3>
        <span className="badge">
          {t('steps')} · {nodes.length}/50
        </span>
      </div>
      <div className="rule-graph">
        <div className="rule-map">
          <Chain project={project} value={value} selection={node?.id} select={inspect} />
          <button
            type="button"
            className="button compact"
            disabled={max}
            onClick={() => add({ from: null, port: 'next' })}
          >
            <Plus aria-hidden size={15} />
            {t(node ? 'insert' : 'addFirst')}
          </button>
        </div>
        {node ? (
          <div className="rule-inspector">
            <div className="rule-between">
              <h3 tabIndex={-1} ref={inspector}>
                {t(node.kind)} <span className="muted small">{node.id}</span>
              </h3>
              <div className="rule-buttons">
                <button
                  type="button"
                  className="icon-button"
                  disabled={nodes === up}
                  title={t('earlier')}
                  aria-label={t('earlier')}
                  onClick={() => set(up)}
                >
                  <ArrowUp aria-hidden size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  disabled={nodes === down}
                  title={t('later')}
                  aria-label={t('later')}
                  onClick={() => set(down)}
                >
                  <ArrowDown aria-hidden size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title={t('remove')}
                  aria-label={t('remove')}
                  onClick={() => deleting(node)}
                >
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            </div>
            <NodeFields
              key={node.id}
              project={project}
              value={node}
              set={(next) => set(nodes.map((n) => (n.id === node.id ? next : n)))}
            />
            <div className="rule-branches">
              {ports(node).map((port) => {
                const id = target(node, port),
                  following = nodes.find((n) => n.id === id)
                return (
                  <div className="rule-between" key={port}>
                    <span className={'rule-case case-' + port}>{t(port)}</span>
                    {following && (
                      <button
                        type="button"
                        className="text-action truncate"
                        onClick={() => inspect(following.id)}
                      >
                        {t(following.kind)} · {following.id}
                      </button>
                    )}
                    <button
                      type="button"
                      className="button compact"
                      disabled={max}
                      onClick={() => add({ from: node.id, port })}
                    >
                      <Plus size={14} aria-hidden />
                      {t(following ? 'insert' : 'addStep')}
                      <span className="sr-only"> · {t(port)}</span>
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        ) : (
          <p className="rule-guide muted">{t('noSteps')}</p>
        )}
      </div>
      {problem && problem !== 'emptyGraph' && (
        <p role="alert" className="field-error">
          {t(problem)}
        </p>
      )}
      {adding && <StepPicker choose={create} close={() => add(undefined)} />}
      {remove && (
        <DeleteStep
          node={remove}
          graph={nodes}
          close={() => deleting(undefined)}
          apply={(next) => {
            set(next)
            deleting(undefined)
            inspect(next[0]?.id)
          }}
        />
      )}
    </section>
  )
}

function Edit({ project, rule, close, preset }: RuleProps & { preset: Template }) {
  const t = useText(ruleText)
  const { locale } = useLocale()
  const {
    api,
    key,
    notify,
    session: { user },
  } = useSite()
  const invalidate = useInvalidate()
  const refreshAccess = useRefreshAccess()
  const [initial] = useState(() =>
    rule ? draftOf(rule) : starter(preset, project.id, user.id, user.timezone, locale),
  )
  const [value, setValue] = useState(initial)
  const [review, setReview] = useState<number>()
  const [discard, ask] = useState(false)
  const [step, select] = useState<string>()
  const [checked, check] = useState(false)
  const path = rule ? '/rules/' + rule.id : '/rules'
  const save = useCommand<RuleDetail>(async (result) => {
    // Creating the project's service account changes the access revision.
    // Wait for that revision before opening another rule or a simulation.
    if (result.service_actor && !rule?.service_actor) await refreshAccess()
    else await invalidate('/rules')
    notify(t('saved'))
    close()
  })
  const stale = failure(save.error).status === 412
  const latest = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<RuleDetail>(path, { signal }),
    enabled: !!rule && stale,
    staleTime: 0,
  })
  const conflict = stale && !!latest.data && latest.data.version !== rule?.version
  const agreed = conflict && review === latest.data?.version
  const { trigger, scope, nodes } = value
  const incomplete = nodes.find((n) => !ready(n))
  const problem = !value.name.trim()
    ? 'missingName'
    : scope.kind === 'PROJECT_SET' && scope.project_ids.length < 2
      ? 'setHint'
      : scope.kind !== 'PROJECT' && !value.actor_id
        ? 'missingActor'
        : scope.kind !== 'PROJECT' && !value.scope_confirmed
          ? 'scopeConfirmed'
          : trigger.event === 'schedule' && (!knownTimezone(trigger.time_zone) || !trigger.time)
            ? 'invalidZone'
            : trigger.event === 'schedule' && !trigger.days.length
              ? 'chooseDay'
              : trigger.event === 'schedule' && !trigger.jql.trim()
                ? 'scheduledIssues'
                : (analyse(nodes).error ?? (incomplete ? 'missingStep' : undefined))
  const dirty = !rule || JSON.stringify(initial) !== JSON.stringify(value)
  function leave() {
    if (dirty) ask(true)
    else close()
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (save.isPending || !dirty) return
    check(true)
    if (problem) {
      if (incomplete) select(incomplete.id)
      return
    }
    if (stale && !agreed) return
    save.mutate({
      path,
      options: {
        method: rule ? 'PATCH' : 'POST',
        version: agreed ? review : rule?.version,
        body: { ...value, name: value.name.trim() },
      },
    })
  }
  return (
    <Dialog
      size="full"
      title={t(rule ? 'editRule' : 'newRule')}
      busy={save.isPending}
      onClose={leave}
      className="rule-dialog"
    >
      <form
        className="dialog-form"
        noValidate
        onKeyDown={stale ? requireConfirmation : undefined}
        onSubmit={submit}
      >
        <fieldset className="rule-form" disabled={save.isPending}>
          <div className="rule-basics">
            <label className="field">
              {t('ruleName')}
              <input
                data-focus
                className="control"
                autoComplete="off"
                maxLength={150}
                value={value.name}
                aria-invalid={checked && !value.name.trim()}
                onChange={(e) => setValue({ ...value, name: e.target.value })}
              />
            </label>
            <TriggerFields value={value.trigger} set={(trigger) => setValue({ ...value, trigger })} />
          </div>
          <ScopeFields project={project} owner={rule?.owner_id ?? user.id} value={value} set={setValue} />
          <Graph
            project={project}
            value={value}
            set={(nodes) => setValue({ ...value, nodes })}
            selection={step}
            select={select}
          />
        </fieldset>
        {rule?.state === 'ENABLED' && <p className="small muted">{t('saveNote')}</p>}
        {save.isError && <Problem reason={save.error}>{stale ? t('stale') : undefined}</Problem>}
        {conflict && latest.data && (
          <div className="rule-fields">
            <h3>{t('activeVersion')}</h3>
            <RuleSnapshot rule={latest.data} project={project} />
            <label className="check">
              <input
                type="checkbox"
                checked={agreed}
                onChange={(e) => setReview(e.target.checked ? latest.data.version : undefined)}
              />
              {t('applyLatest')}
            </label>
          </div>
        )}
        {stale && latest.isError && <Problem reason={latest.error} retry={() => void latest.refetch()} />}
        <footer className="dialog-actions">
          {checked && problem && (
            <span className="field-error" role="alert">
              {t(problem)}
              {problem === 'missingStep' && incomplete ? ' · ' + incomplete.id : ''}
            </span>
          )}
          <Cancel onClick={leave} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!dirty || (stale && !agreed)} icon={Save}>
            {t(stale ? 'applyLatest' : 'saveDraft')}
          </Submit>
        </footer>
      </form>
      {discard && (
        <Dialog title={t('lostDraft')} size="small" onClose={() => ask(false)}>
          <div className="dialog-form">
            <p>{t('lostHint')}</p>
            <footer className="dialog-actions">
              <Cancel onClick={() => ask(false)} />
              <button type="button" className="button danger" onClick={close}>
                {t('discard')}
              </button>
            </footer>
          </div>
        </Dialog>
      )}
    </Dialog>
  )
}
export function RuleEditor(props: RuleProps) {
  const t = useText(ruleText)
  const [preset, set] = useState<Template | undefined>(props.rule ? 'blank' : undefined)
  if (preset) return <Edit {...props} preset={preset} />
  return (
    <Dialog title={t('newRule')} onClose={props.close}>
      <div className="dialog-form">
        <p className="small muted">{t('template')}</p>
        {templates.map((key, i) => {
          const Icon = presetIcons[key]
          return (
            <button
              type="button"
              data-focus={i === 0 ? true : undefined}
              key={key}
              className="rule-choice"
              onClick={() => set(key)}
            >
              <span className="rule-icon">
                <Icon size={19} aria-hidden />
              </span>
              <span>
                <strong>{t(key)}</strong>
                <span className="small muted">{t(hints[key])}</span>
              </span>
              <ChevronRight size={17} aria-hidden />
            </button>
          )
        })}
      </div>
    </Dialog>
  )
}
export function StateConfirmation({ rule, project, close }: Required<RuleProps>) {
  const t = useText(ruleText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const disable = rule.state === 'ENABLED'
  const action = disable ? 'disable' : 'publish'
  const save = useCommand<RuleDetail>(async () => {
    await invalidate('/rules')
    notify(t(disable ? 'disabled' : 'published'))
    close()
  })
  return (
    <Dialog title={t(action) + ' · ' + rule.name} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate({
            path: '/rules/' + rule.id + '/' + action,
            options: { method: 'POST', version: rule.version, body: {} },
          })
        }}
      >
        <p>{t(disable ? 'disableHint' : 'publishHint')}</p>
        <RuleSnapshot rule={rule} project={project} />
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} danger={disable} icon={disable ? Check : CircleCheck}>
            {t(action)}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
