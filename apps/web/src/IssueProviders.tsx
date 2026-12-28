import { useState } from 'react'
import {
  ArrowRight,
  Command,
  ExternalLink,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Link2,
  MessagesSquare,
  PackageCheck,
  Rocket,
  Send,
  ToggleRight,
  Unlink,
} from 'lucide-react'
import type { IssueDetail, Transition } from '../../../packages/contracts/src/types.js'
import type { DevObject } from '../../../packages/contracts/src/development.js'
import type {
  ExternalLink as Linked,
  ServiceOption,
} from '../../../packages/contracts/src/provider-actions.js'
import { providerText } from './provider-text'
import { integrationText } from './integration-text'
import { issueText } from './issue-text'
import {
  allowedDestination,
  developmentOrder,
  developmentState,
  pageId,
  serviceActions,
} from './provider-model'
import { useText, useLocale } from './locale'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { useCatalogLabel } from './project-context'
import { Dialog, Cancel, More, Problem, Submit, requireConfirmation } from './ui'
import { failure } from './identity'
import { formatDate } from './projects'
import { Loading } from './frame'
import './styles/providers.css'

const icons = {
  PULL_REQUEST: GitPullRequest,
  BUILD: PackageCheck,
  BRANCH: GitBranch,
  COMMIT: GitCommitHorizontal,
  DEPLOYMENT: Rocket,
  FEATURE_FLAG: ToggleRight,
}
const remote = { target: '_blank', rel: 'noopener noreferrer nofollow' }
function Development({ data }: { data: DevObject[] }) {
  const t = useText(providerText),
    { locale } = useLocale(),
    { session } = useSite()
  return (
    <section className="provider-section">
      <h3>{t('development')}</h3>
      {developmentOrder.map((kind) => {
        const items = data.filter((row) => row.kind === kind)
        if (!items.length) return null
        const Icon = icons[kind]
        return (
          <div className="provider-group" key={kind}>
            <h4>
              <Icon size={16} aria-hidden />
              {t(kind)}
            </h4>
            {items.map((item) => {
              const state = developmentState(item.state)
              const date = item.completed_at ?? item.occurred_at
              return (
                <div className="provider-item" key={item.id}>
                  <div>
                    <a {...remote} href={item.url}>
                      {item.title || item.external_id} <ExternalLink size={13} aria-hidden />
                    </a>
                    <div className="small muted">
                      {[item.service, item.environment, formatDate(date, locale, session.user.timezone, true)]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className="provider-labels">
                    <span className="badge" data-state={state}>
                      {state ? t(state) : item.state}
                    </span>
                    {kind === 'PULL_REQUEST' && item.approved !== null && (
                      <span className={'badge' + (item.approved ? ' positive' : '')}>
                        {t(item.approved ? 'approved' : 'pending')}
                      </span>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })}
    </section>
  )
}

type Edit = 'page' | 'chat' | Linked
type Editor = { issue: IssueDetail; edit: Edit; services: ServiceOption[]; close: () => void }
function ServiceForm({ issue, edit, services, close }: Editor) {
  const t = useText(providerText),
    provider = useText(integrationText)
  const { notify } = useSite(),
    invalidate = useInvalidate()
  const [selected, connect] = useState(services.length === 1 ? services[0]!.id : '')
  const [url, link] = useState(''),
    [id, identify] = useState(''),
    [title, rename] = useState('')
  const [destination, target] = useState('')
  const address = pageId(url)
  const single = services.find((row) => row.id === selected)
  const pending = typeof edit === 'object' ? edit : null
  const attaching = edit === 'page'
  const base = '/issues/' + issue.id
  const ready =
    !!pending ||
    (!!single &&
      (attaching
        ? !!title.trim() && !!address && address === id.trim()
        : allowedDestination(destination.trim())))
  const save = useCommand(async () => {
    await invalidate(base + '/integrations', '/audit')
    notify(t(pending ? 'unlinked' : attaching ? 'linked' : 'sent'))
    close()
  })
  function submit() {
    if (!ready || save.isPending) return
    if (pending)
      return save.mutate({
        path: base + '/integrations/' + pending.id,
        options: { method: 'DELETE', version: pending.version },
      })
    const body = attaching
      ? { connection_id: selected, external_id: id.trim(), url: url.trim(), title: title.trim() }
      : { connection_id: selected, destination: destination.trim() }
    save.mutate({
      path: base + (attaching ? '/integrations' : '/notify-chat'),
      options: { method: 'POST', body },
    })
  }
  return (
    <Dialog
      title={t(pending ? 'unlink' : attaching ? 'page' : 'notify')}
      busy={save.isPending}
      onClose={close}
    >
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {pending ? (
          <>
            <strong className="provider-copy">{pending.title}</strong>
            <p>{t('unlinkHint')}</p>
          </>
        ) : (
          <>
            <label className="field">
              {t('connect')}
              <select
                className="control"
                required
                value={selected}
                disabled={save.isPending}
                onChange={(event) => connect(event.target.value)}
              >
                <option value="">{t('choose')}</option>
                {services.map((row) => (
                  <option key={row.id} value={row.id}>
                    {provider(row.provider)} · {row.name}
                  </option>
                ))}
              </select>
            </label>
            {attaching ? (
              <>
                <label className="field">
                  {t('address')}
                  <input
                    className="control"
                    type="url"
                    required
                    data-focus
                    maxLength={2048}
                    value={url}
                    placeholder="https://company.atlassian.net/wiki/spaces/OPS/pages/992"
                    onChange={(event) => {
                      const value = event.target.value
                      link(value)
                      identify(pageId(value))
                    }}
                  />
                </label>
                <label className="field">
                  {t('id')}
                  <input
                    className="control"
                    value={id}
                    maxLength={255}
                    required
                    inputMode="numeric"
                    onChange={(event) => identify(event.target.value)}
                  />
                </label>
                {url && (!address || address !== id.trim()) && (
                  <p role="alert" className="field-error">
                    {t('badUrl')}
                  </p>
                )}
                <label className="field">
                  {t('title')}
                  <input
                    className="control"
                    required
                    maxLength={255}
                    value={title}
                    onChange={(event) => rename(event.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="field">
                  {t('destination')}
                  <input
                    data-focus
                    className="control"
                    required
                    maxLength={255}
                    spellCheck={false}
                    aria-invalid={!!destination && !allowedDestination(destination.trim())}
                    value={destination}
                    onChange={(event) => target(event.target.value)}
                  />
                </label>
                <strong className="provider-copy">
                  {issue.key} · {issue.summary}
                </strong>
                <p className="small muted">{t('externalHint')}</p>
              </>
            )}
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit
            busy={save.isPending}
            disabled={!ready}
            danger={!!pending}
            icon={pending ? Unlink : attaching ? Link2 : Send}
          >
            {t(pending ? 'unlink' : attaching ? 'attach' : 'send')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function TransitionCommand({ issue, close }: { issue: IssueDetail; close: () => void }) {
  const options = usePages<Transition>('/issues/' + issue.id + '/transitions')
  const t = useText(providerText),
    it = useText(issueText),
    label = useCatalogLabel()
  const [id, select] = useState(''),
    [resolution, pick] = useState('')
  const choices = options.items.filter((move) => !move.fields.custom_fields?.some((field) => field.required))
  const move = choices.find((row) => row.id === id)
  const target = move?.fields.resolution_id
  const command =
    move && (!target?.required || resolution)
      ? ['transition', issue.id, issue.version, move.id, resolution].join(' ').trim()
      : ''
  return (
    <Dialog title={t('transition')} onClose={close}>
      <div className="dialog-form">
        {options.isPending ? (
          <Loading />
        ) : options.isError ? (
          <Problem reason={options.error} retry={() => void options.refetch()} />
        ) : choices.length ? (
          <label className="field">
            {it('transition')}
            <select
              className="control"
              value={id}
              data-focus
              onChange={(event) => {
                select(event.target.value)
                pick('')
              }}
            >
              <option value="">{it('chooseTransition')}</option>
              {choices.map((m) => (
                <option key={m.id} value={m.id}>
                  {label(m)} · {label(m.to_status)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p>{it('noTransition')}</p>
        )}
        <More list={options} />
        {target && (
          <label className="field">
            {it('resolution_id')}
            <select className="control" value={resolution} onChange={(event) => pick(event.target.value)}>
              <option value="">{it('chooseResolution')}</option>
              {target.options.map((item) => (
                <option key={item.id} value={item.id}>
                  {label(item)}
                </option>
              ))}
            </select>
          </label>
        )}
        {command && (
          <>
            <textarea
              readOnly
              rows={3}
              className="control provider-command"
              value={command}
              aria-label={t('transition')}
              onFocus={(event) => event.target.select()}
            />
            <p className="muted small">{t('transitionHint')}</p>
          </>
        )}
      </div>
    </Dialog>
  )
}

export default function IssueProviders({ issue }: { issue: IssueDetail }) {
  const t = useText(providerText)
  const base = '/issues/' + issue.id
  const dev = usePages<DevObject>(base + '/development')
  const links = usePages<Linked>(base + '/integrations')
  const editable =
    !issue.archived_at &&
    issue.permissions.some((value) => ['issue.link', 'comment.shared', 'issue.transition'].includes(value))
  const list = usePages<ServiceOption>(
    '/projects/' + issue.project_id + '/service-options?limit=100',
    editable,
  )
  const services = serviceActions(list.isSuccess ? list.items : [], issue.permissions)
  const [edit, show] = useState<Edit>()
  const [command, help] = useState(false)
  const transition =
    editable &&
    issue.permissions.includes('issue.transition') &&
    list.items.some((item) => item.provider === 'SLACK' || item.provider === 'TEAMS')
  const visible = !!links.items.length || !!services.pages.length || !!services.chat.length || transition
  const errors = [dev, links, list].filter(
    (request) => request.isError && failure(request.error).status !== 403,
  )
  return (
    <>
      {errors.map((request, index) => (
        <Problem key={index} reason={request.error} retry={() => void request.refetch()} />
      ))}
      {dev.isSuccess && dev.items.length > 0 && (
        <>
          <Development data={dev.items} />
          <More list={dev} />
        </>
      )}
      {visible && (
        <section className="provider-section">
          <h3>{t('external')}</h3>
          {links.isSuccess &&
            links.items.map((item) => (
              <div className="provider-item" key={item.id}>
                <a href={item.url} {...remote}>
                  {item.title} <ExternalLink size={13} aria-hidden />
                </a>
                {issue.permissions.includes('issue.link') && (
                  <button
                    type="button"
                    className="icon-button"
                    title={t('unlink')}
                    aria-label={t('unlink') + ' · ' + item.title}
                    onClick={() => show(item)}
                  >
                    <Unlink size={15} aria-hidden />
                  </button>
                )}
              </div>
            ))}
          <More list={links} />
          <div className="provider-buttons">
            {!!services.pages.length && (
              <button type="button" className="button plain compact" onClick={() => show('page')}>
                <Link2 size={15} aria-hidden />
                {t('add')}
              </button>
            )}
            {!!services.chat.length && (
              <button type="button" className="button plain compact" onClick={() => show('chat')}>
                <MessagesSquare size={15} aria-hidden />
                {t('notify')}
              </button>
            )}
            {transition && (
              <button type="button" className="button plain compact" onClick={() => help(true)}>
                <Command size={15} aria-hidden />
                {t('transition')}
                <ArrowRight size={14} aria-hidden />
              </button>
            )}
          </div>
        </section>
      )}
      <More list={list} />
      {edit && (
        <ServiceForm
          issue={issue}
          services={edit === 'chat' ? services.chat : services.pages}
          edit={edit}
          close={() => show(undefined)}
        />
      )}
      {command && <TransitionCommand issue={issue} close={() => help(false)} />}
    </>
  )
}
