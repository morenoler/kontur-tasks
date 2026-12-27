import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Copy, ExternalLink, Link2, Pencil, Plus } from 'lucide-react'
import type { FormInfo, FormPolicy } from '../../../packages/contracts/src/forms.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { useText } from './locale'
import { failure } from './identity'
import { Loading } from './frame'
import { Cancel, Dialog, More, Problem, Submit } from './ui'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { formText } from './form-text'
import FormEditor from './FormEditor'
import './styles/forms.css'

type Change = { kind: 'publish' | 'close'; form: FormInfo } | { kind: 'policy'; policy: FormPolicy }
type Action = Change | { kind: 'edit'; form?: FormInfo } | { kind: 'link'; form: FormInfo }
const policyPath = '/settings/public-forms'
function ShareForm({ form, close }: { form: FormInfo; close: () => void }) {
  const t = useText(formText)
  const { api, tenant } = useSite()
  const [url, setURL] = useState('')
  const [error, setError] = useState<unknown>()
  const [hint, setHint] = useState<'copied' | 'manual'>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    api
      .request<{ token: string | null; revision_id: string }>('/forms/' + form.id + '/link', { signal })
      .then((data) => {
        if (signal.aborted) return
        if (data.revision_id !== form.current_revision_id) {
          setError({ status: 409 })
          return
        }
        setURL(
          window.location.origin +
            '/forms/' +
            tenant.id +
            '/' +
            form.id +
            (data.token ? '#token=' + data.token : ''),
        )
      })
      .catch((reason) => {
        if (!signal.aborted) setError(reason)
      })
    return () => controller.abort()
  }, [api, tenant.id, form.id, form.current_revision_id])
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setHint('copied')
    } catch {
      setHint('manual')
    }
  }
  return (
    <Dialog title={t('link')} onClose={close}>
      <div className="dialog-form">
        <h3>{form.title}</h3>
        {error ? (
          <Problem reason={error} />
        ) : !url ? (
          <Loading />
        ) : (
          <>
            {form.published_mode === 'PUBLIC' && <p className="note small">{t('publicHint')}</p>}
            <label className="field">
              {t('url')}
              <input className="control" value={url} readOnly onFocus={(e) => e.target.select()} />
            </label>
            <div className="form-row-actions">
              <button type="button" className="button" onClick={() => void copy()}>
                <Copy aria-hidden size={16} />
                {t('copy')}
              </button>
              <a className="text-action" target="_blank" rel="noopener noreferrer" href={url}>
                {t('open')}
                <ExternalLink size={15} aria-hidden />
              </a>
            </div>
            {hint && (
              <span role="status" className="small muted">
                {t(hint)}
              </span>
            )}
          </>
        )}
        <div className="dialog-actions">
          <button type="button" className="button primary" onClick={close}>
            {t('done')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
function Confirmation({ action, close, project }: { action: Change; close: () => void; project: string }) {
  const t = useText(formText)
  const invalidate = useInvalidate()
  const refresh = () => invalidate('/projects/' + project + '/forms', policyPath, '/audit')
  const save = useCommand(async () => {
    await refresh()
    close()
  })
  const { kind } = action
  const enabled = kind === 'policy' && action.policy.enabled
  const title = kind === 'policy' ? (enabled ? 'deny' : 'allow') : kind === 'close' ? 'close' : 'confirm'
  const button =
    kind === 'policy' ? (enabled ? 'denyYes' : 'allowYes') : kind === 'close' ? 'revoke' : 'publish'
  const error = failure(save.error)
  function submit() {
    if (save.isPending) return
    save.mutate(
      action.kind === 'policy'
        ? {
            path: policyPath,
            options: { method: 'PATCH', body: { enabled: !enabled }, version: action.policy.version },
          }
        : {
            path: '/forms/' + action.form.id + '/' + (action.kind === 'publish' ? 'publish' : 'revoke'),
            options: { method: 'POST', version: action.form.version },
          },
      { onError: () => void refresh() },
    )
  }
  return (
    <Dialog title={t(title)} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        {action.kind === 'policy' ? (
          <p>{t(enabled ? 'denyHint' : 'allowHint')}</p>
        ) : (
          <>
            <strong>{action.form.title}</strong>
            {action.kind === 'close' ? (
              <p>{t('closeHint')}</p>
            ) : (
              <>
                <p>
                  {t(action.form.mode)} · {t('questions')} {action.form.questions.length}
                </p>
                {action.form.mode === 'PUBLIC' && <p className="note small">{t('publicHint')}</p>}
                {action.form.current_revision_id && <p className="muted small">{t('replaceHint')}</p>}
              </>
            )}
          </>
        )}
        {save.isError && (
          <Problem reason={save.error}>
            {error.status === 422
              ? t(error.errors?.some((e) => e.code === 'REQUIRED_SOURCE') ? 'missing' : 'incorrect')
              : error.status === 403 && kind === 'publish'
                ? t('disabled')
                : undefined}
          </Problem>
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} danger={enabled || kind === 'close'}>
            {t(button)}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
export default function FormSettings({ project }: { project: ProjectDetail }) {
  const { key, api, tenant } = useSite()
  const t = useText(formText)
  const [action, setAction] = useState<Action>()
  const list = usePages<FormInfo>('/projects/' + project.id + '/forms')
  const manager = ['admin', 'owner'].includes(tenant.role)
  const policy = useQuery({
    queryKey: [...key, policyPath],
    queryFn: ({ signal }) => api.request<FormPolicy>(policyPath, { signal }),
    enabled: manager,
  })
  const close = () => setAction(undefined)
  return (
    <section className="project-section form-settings" aria-label={t('title')}>
      <header>
        <h2>{t('title')}</h2>
        <button className="button compact" type="button" onClick={() => setAction({ kind: 'edit' })}>
          <Plus size={16} aria-hidden />
          {t('add')}
        </button>
      </header>
      <p className="muted small">{t('intro')}</p>
      {policy.data && (
        <button
          type="button"
          className="text-action form-policy"
          onClick={() => setAction({ kind: 'policy', policy: policy.data })}
        >
          {t(policy.data.enabled ? 'deny' : 'allow')}
        </button>
      )}
      {manager && policy.isError && <Problem reason={policy.error} retry={() => void policy.refetch()} />}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : (
        <>
          <ul className="form-list">
            {list.items.map((form) => (
              <li key={form.id}>
                <div className="form-meta">
                  <strong>{form.title}</strong>
                  <span className="small muted">{t(form.published_mode ?? form.mode)}</span>
                </div>
                <span className="badge">
                  {t(!form.current_revision_id ? 'draft' : form.has_changes ? 'changed' : 'live')}
                </span>
                <div className="form-row-actions">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('edit')}
                    title={t('edit')}
                    onClick={() => setAction({ kind: 'edit', form })}
                  >
                    <Pencil size={16} />
                  </button>
                  {form.current_revision_id && (
                    <>
                      <button
                        type="button"
                        className="button compact"
                        onClick={() => setAction({ kind: 'link', form })}
                      >
                        <Link2 size={15} aria-hidden />
                        {t('link')}
                      </button>
                      <button
                        type="button"
                        className="text-action"
                        onClick={() => setAction({ kind: 'close', form })}
                      >
                        {t('close')}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="button compact"
                    onClick={() => setAction({ kind: 'publish', form })}
                  >
                    {t(form.current_revision_id ? 'republish' : 'publish')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <More list={list} />
        </>
      )}
      {action &&
        (action.kind === 'edit' ? (
          <FormEditor
            project={project}
            initial={action.form}
            current={list.items.find((f) => f.id === action.form?.id)}
            close={close}
          />
        ) : action.kind === 'link' ? (
          <ShareForm form={action.form} close={close} />
        ) : (
          <Confirmation project={project.id} action={action} close={close} />
        ))}
    </section>
  )
}
