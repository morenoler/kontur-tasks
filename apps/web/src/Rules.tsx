import {
  CirclePause,
  CirclePlay,
  History,
  Pencil,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Workflow,
  Zap,
} from 'lucide-react'
import { useState } from 'react'
import type { RuleDetail } from '../../../packages/contracts/src/rules.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import { useText } from './locale'
import { canManageTeam } from './organization'
import { RuleEditor, StateConfirmation } from './RuleEditor'
import { RuleRuns } from './RuleRuns'
import { ruleText } from './rule-text'
import { Blank, More, Problem, SearchBox } from './ui'
import { usePages, useSite } from './work-context'

type Selection = { rule: RuleDetail; action: 'edit' | 'state' | 'history' | 'preview' | 'startRule' }
export default function Rules({ project }: { project: ProjectDetail }) {
  const t = useText(ruleText)
  const {
    session: { user },
    tenant,
  } = useSite()
  const list = usePages<RuleDetail>('/rules?project_id=' + project.id + '&limit=50')
  const [query, filter] = useState('')
  const [selected, open] = useState<Selection | 'new'>()
  const term = query.trim().toLocaleLowerCase()
  const rows = list.items.filter((row) =>
    (row.name + ' ' + t(row.trigger.event) + ' ' + t(row.state)).toLocaleLowerCase().includes(term),
  )
  const close = () => open(undefined)
  return (
    <section className="rule-list">
      <div className="rule-between">
        <h2>{t('rules')}</h2>
        <button type="button" className="button primary" onClick={() => open('new')}>
          <Plus size={16} aria-hidden />
          {t('newRule')}
        </button>
      </div>
      {list.items.length > 0 && (
        <SearchBox label={t('filter')} clear={t('reset')} value={query} onChange={filter} />
      )}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : (
        <>
          {!rows.length &&
            !list.hasNextPage &&
            (term ? (
              <Blank icon={Search} title={t('notFound')}>
                <button type="button" className="button" onClick={() => filter('')}>
                  {t('reset')}
                </button>
              </Blank>
            ) : (
              <Blank title={t('empty')} hint={t('emptyHint')} icon={Workflow} />
            ))}
          {rows.map((rule) => {
            const enabled = rule.state === 'ENABLED'
            const edit =
              (rule.owner_id === user.id || canManageTeam(tenant.role)) &&
              (rule.scope.kind === 'PROJECT' || canManageTeam(tenant.role))
            return (
              <article className="rule-record" key={rule.id}>
                <div className="rule-between">
                  <h3>{rule.name}</h3>
                  <span
                    className={'badge dot ' + (enabled ? 'positive' : rule.state === 'DRAFT' ? 'blue' : '')}
                  >
                    {t(rule.state)}
                  </span>
                </div>
                <div className="rule-meta">
                  <span>
                    <Zap size={14} aria-hidden />
                    {t(rule.trigger.event)}
                  </span>
                  <span>{t(rule.scope.kind)}</span>
                  <span>
                    {t('steps')} · {rule.nodes.length}
                  </span>
                  <span>
                    {t('revision')} {rule.revision}
                  </span>
                </div>
                <p className="small muted">
                  {t('owner')} · {project.members.find((p) => p.id === rule.owner_id)?.name ?? t('unknown')}
                  {' · '}
                  {t('actor')} ·{' '}
                  {rule.service_actor
                    ? t('serviceActor')
                    : (project.members.find((p) => p.id === rule.actor_id)?.name ?? t('unknown'))}
                </p>
                <div className="rule-buttons">
                  {enabled && rule.trigger.event === 'manual' && (
                    <button
                      type="button"
                      className="button compact primary"
                      onClick={() => open({ rule, action: 'startRule' })}
                    >
                      <Play size={14} aria-hidden />
                      {t('startRule')}
                    </button>
                  )}
                  {edit && (
                    <button
                      type="button"
                      className={'button compact' + (!enabled ? ' primary' : '')}
                      onClick={() => open({ rule, action: 'state' })}
                    >
                      {enabled ? <CirclePause size={15} aria-hidden /> : <CirclePlay size={15} aria-hidden />}
                      {t(enabled ? 'disable' : 'publish')}
                    </button>
                  )}
                  {edit && (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => open({ rule, action: 'edit' })}
                    >
                      <Pencil size={14} aria-hidden />
                      {t('editRule')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="button compact"
                    onClick={() => open({ rule, action: 'preview' })}
                  >
                    <SlidersHorizontal size={14} aria-hidden />
                    {t('preview')}
                  </button>
                  <button
                    type="button"
                    className="button compact plain"
                    onClick={() => open({ rule, action: 'history' })}
                  >
                    <History size={15} aria-hidden />
                    {t('history')}
                  </button>
                </div>
              </article>
            )
          })}
        </>
      )}
      <More list={list} />
      {selected &&
        (selected === 'new' ? (
          <RuleEditor project={project} close={close} />
        ) : selected.action === 'edit' ? (
          <RuleEditor rule={selected.rule} project={project} close={close} />
        ) : selected.action === 'state' ? (
          <StateConfirmation rule={selected.rule} project={project} close={close} />
        ) : (
          <RuleRuns rule={selected.rule} action={selected.action} close={close} />
        ))}
    </section>
  )
}
