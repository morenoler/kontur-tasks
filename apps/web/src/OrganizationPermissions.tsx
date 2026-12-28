import { useQuery } from '@tanstack/react-query'
import { Plus, ShieldCheck, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Group } from '../../../packages/contracts/src/access.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import type {
  OrganizationPolicy,
  OrganizationGrant,
  OrganizationAction,
} from '../../../packages/contracts/src/policy.js'
import { accessText } from './access-text'
import { common, useText } from './locale'
import { policyText } from './policy-text'
import { Cancel, Dialog, More, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, usePages, useRefreshAccess, useSite } from './work-context'

const labels = {
  heading: ['Права организации', 'Organization permissions'],
  edit: ['Настроить права организации', 'Manage organization permissions'],
  'project.create': ['Создавать локальные проекты', 'Create team projects'],
  'bulk.use': ['Выполнять массовые операции', 'Run bulk operations'],
  'goal.manage': ['Управлять целями организации', 'Manage organization goals'],
  defaults: [
    'Администраторы и владельцы могут создавать проекты. Для массовых действий нужно отдельное разрешение и доступ к каждой задаче.',
    'Administrators and owners can create projects. Bulk operations require separate permission and access to each issue.',
  ],
  affected: ['Изменений в правах', 'Permission changes'],
  saved: ['Права организации обновлены', 'Organization permissions updated'],
} as const
const path = '/organization/grants'
function who(grant: OrganizationGrant) {
  return 'user_id' in grant.subject ? 'u.' + grant.subject.user_id : 'g.' + grant.subject.group_id
}
function ruleKey(grant: OrganizationGrant) {
  return [grant.action, grant.effect, who(grant)].join(':')
}

function Editor({ current, close }: { current: OrganizationPolicy; close: () => void }) {
  const t = useText(labels)
  const p = useText(policyText)
  const a = useText(accessText)
  const base = useText(common)
  const refresh = useRefreshAccess()
  const { notify } = useSite()
  const [initial] = useState(current)
  const [grants, setGrants] = useState(current.grants)
  const [choice, setChoice] = useState('')
  const [review, setReview] = useState(false)
  const [action, setAction] = useState<OrganizationAction>('project.create')
  const [effect, setEffect] = useState<OrganizationGrant['effect']>('ALLOW')
  const groups = usePages<Group>('/groups?limit=100')
  const users = usePages<Member>('/members?limit=100')
  const save = useCommand<OrganizationPolicy>(async () => {
    await refresh(true)
    close()
    notify(t('saved'))
  })
  const people = users.items.filter(
    (u) => u.state === 'ACTIVE' && u.role !== 'guest' && u.role !== 'customer',
  )
  const options = [
    ...people.map((u) => ({ id: 'u.' + u.user_id, name: u.name, kind: a('people') })),
    ...groups.items
      .filter((g) => g.active)
      .map((g) => ({ id: 'g.' + g.id, name: g.name, kind: a('groups') })),
  ]
  const subject = choice.startsWith('u.') ? { user_id: choice.slice(2) } : { group_id: choice.slice(2) }
  const entry = { subject, action, effect }
  const before = new Set(initial.grants.map(ruleKey)),
    after = new Set(grants.map(ruleKey))
  const diff =
    [...before].filter((k) => !after.has(k)).length + [...after].filter((k) => !before.has(k)).length
  const stale = current.version !== initial.version
  return (
    <Dialog title={t('edit')} onClose={close} busy={save.isPending} size="wide">
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!diff || save.isPending || stale) return
          if (!review) {
            setReview(true)
            return
          }
          save.mutate({ path, options: { method: 'PUT', version: initial.version, body: { grants } } })
        }}
      >
        <p className="muted">{t('defaults')}</p>
        {!review && (
          <>
            <div className="policy-line">
              <label className="field">
                {p('subject')}
                <select
                  className="control"
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                  data-focus
                >
                  <option value="">{p('select')}</option>
                  {[a('people'), a('groups')].map((kind) => (
                    <optgroup key={kind} label={kind}>
                      {options
                        .filter((item) => item.kind === kind)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.name}
                          </option>
                        ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className="field">
                {p('action')}
                <select
                  className="control"
                  value={action}
                  onChange={(e) => setAction(e.target.value as OrganizationAction)}
                >
                  <option value="project.create">{t('project.create')}</option>
                  <option value="bulk.use">{t('bulk.use')}</option>
                  <option value="goal.manage">{t('goal.manage')}</option>
                </select>
              </label>
            </div>
            {users.isError && <Problem reason={users.error} retry={() => void users.refetch()} />}
            <More list={users} />
            {groups.isError && <Problem reason={groups.error} retry={() => void groups.refetch()} />}
            <More list={groups} />
            <div className="policy-line">
              <label className="field">
                {p('effect')}
                <select
                  className="control"
                  value={effect}
                  onChange={(e) => setEffect(e.target.value as OrganizationGrant['effect'])}
                >
                  <option value="ALLOW">{p('ALLOW')}</option>
                  <option value="DENY">{p('DENY')}</option>
                </select>
              </label>
              <button
                type="button"
                className="button"
                disabled={!choice || after.has(ruleKey(entry))}
                onClick={() => {
                  setGrants([...grants, entry])
                  setChoice('')
                }}
              >
                <Plus aria-hidden size={16} />
                {p('addRule')}
              </button>
            </div>
            {choice && after.has(ruleKey(entry)) && <span className="field-hint">{p('duplicate')}</span>}
          </>
        )}
        {review && (
          <p className="note">
            {p('recheck')} {t('affected')} · {diff}
          </p>
        )}
        <ul className="policy-entries">
          {[...grants, ...(review ? initial.grants.filter((g) => !after.has(ruleKey(g))) : [])].map((g) => {
            const source = options.find((o) => o.id === who(g))
            const title = source
              ? source.kind + ' · ' + source.name
              : a('unavailable') + ' · ' + who(g).slice(2)
            const text = p(g.effect) + ' · ' + t(g.action)
            const removed = !after.has(ruleKey(g))
            return (
              <li key={ruleKey(g)}>
                <div>
                  <strong>{title}</strong>
                  {removed ? (
                    <del>{text}</del>
                  ) : !before.has(ruleKey(g)) ? (
                    <ins>{text}</ins>
                  ) : (
                    <span>{text}</span>
                  )}
                </div>
                {!review && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={[p('clear'), title, text].join(' · ')}
                    onClick={() => setGrants(grants.filter((existing) => existing !== g))}
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        {save.isError && <Problem reason={save.error} />}
        {stale && <Problem reason={{ status: 412 }}>{p('stale')}</Problem>}
        <div className="dialog-actions">
          {review ? (
            <button
              type="button"
              className="button"
              disabled={save.isPending}
              onClick={() => setReview(false)}
            >
              {base('back')}
            </button>
          ) : (
            <Cancel onClick={close} />
          )}
          <Submit busy={save.isPending} disabled={stale || !diff}>
            {p(review ? 'publish' : 'review')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export default function OrganizationPermissions() {
  const t = useText(labels)
  const p = useText(policyText)
  const { api, key } = useSite()
  const [editing, setEditing] = useState(false)
  const current = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<OrganizationPolicy>(path, { signal }),
  })
  return (
    <section className="project-section organization-policy" aria-label={t('heading')}>
      <header>
        <h2>
          {t('heading')}{' '}
          {current.data && (
            <span className="badge">
              {p('version')} {current.data.version}
            </span>
          )}
        </h2>
        <button
          type="button"
          className="button compact"
          disabled={!current.data}
          onClick={() => setEditing(true)}
        >
          <ShieldCheck size={16} aria-hidden />
          {t('edit')}
        </button>
      </header>
      {current.isError && <Problem reason={current.error} retry={() => void current.refetch()} />}
      <p className="muted">{t('defaults')}</p>
      {current.data && editing && <Editor current={current.data} close={() => setEditing(false)} />}
    </section>
  )
}
