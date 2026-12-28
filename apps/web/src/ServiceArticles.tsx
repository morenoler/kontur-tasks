import { BookOpen, Pencil, Plus, Send, Archive } from 'lucide-react'
import { useState } from 'react'
import type { CustomerOrg, ServicePortal } from '../../../packages/contracts/src/service.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import type { NewArticle, KnowledgeArticle } from '../../../packages/contracts/src/service-knowledge.js'
import { useText, common } from './locale'
import { Blank, Dialog, Cancel, Submit, Problem, More } from './ui'
import { Loading } from './frame'
import {
  InputField,
  SelectField,
  CheckField,
  useServiceTime,
  useServiceQuery,
  toggled,
} from './service-common'
import { knowledgeText } from './service-settings-text'
import { serviceText } from './service-text'
import { useCommand, useInvalidate, usePages, useRefreshAccess, useSite } from './work-context'
import './styles/service-settings.css'

type Props = { portal: ServicePortal; project: ProjectDetail; manage: boolean }
function EntryEditor({
  article,
  portal,
  project,
  close,
}: Props & { article?: KnowledgeArticle; close: () => void }) {
  const t = useText(knowledgeText)
  const { notify } = useSite(),
    refresh = useInvalidate(),
    access = useRefreshAccess()
  const [title, rename] = useState(article?.title ?? '')
  const [body, edit] = useState(article?.body ?? '')
  const [language, choose] = useState<NewArticle['language']>(article?.language ?? portal.locale)
  const [audience, scope] = useState<NewArticle['audience']>(article?.audience ?? 'BRAND')
  const [selected, select] = useState(article?.organization_ids ?? [])
  const limited = audience === 'ORGANIZATIONS'
  const orgs = useServiceQuery<{ data: CustomerOrg[] }>(
    '/service/portals/' + portal.id + '/organizations',
    limited,
  )
  const available = orgs.data?.data.filter((o) => o.active) ?? []
  const unavailable = selected.filter((id) => !available.some((o) => o.id === id))
  const ready =
    !!title.trim() &&
    !!body.trim() &&
    (!limited || (orgs.isSuccess && selected.length > 0 && selected.length <= 100 && !unavailable.length))
  const save = useCommand<KnowledgeArticle>(async (result) => {
    if (article?.published_revision_id && result.state !== 'DRAFT') await access()
    else
      await refresh('/service/projects/' + project.id + '/articles', '/portal/' + portal.slug + '/articles')
    close()
    notify(t('saved'))
  })
  function submit(state: 'DRAFT' | 'PUBLISHED') {
    if (!ready || save.isPending) return
    const input = {
      title: title.trim(),
      body: body.trim(),
      language,
      state,
      audience,
      organization_ids: limited ? selected : [],
    }
    if (article)
      save.mutate({
        path: '/service/articles/' + article.id,
        options: { method: 'PATCH', version: article.version, body: input },
      })
    else
      save.mutate({
        path: '/service/projects/' + project.id + '/articles',
        options: { method: 'POST', body: { ...input, portal_id: portal.id } satisfies NewArticle },
      })
  }
  return (
    <Dialog size="wide" title={t(article ? 'edit' : 'new')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          submit('DRAFT')
        }}
      >
        <InputField label={t('title')} value={title} onChange={rename} focus required maxLength={255} />
        <div className="grid-pair">
          <SelectField
            label={t('language')}
            value={language}
            onChange={(v) => choose(v === 'en' ? 'en' : 'ru')}
          >
            <option value="ru">{t('ru')}</option>
            <option value="en">{t('en')}</option>
          </SelectField>
          <SelectField
            label={t('audience')}
            value={audience}
            onChange={(v) => scope(v === 'ORGANIZATIONS' ? 'ORGANIZATIONS' : 'BRAND')}
          >
            <option value="BRAND">{t('BRAND')}</option>
            <option value="ORGANIZATIONS">{t('ORGANIZATIONS')}</option>
          </SelectField>
        </div>
        {limited && (
          <fieldset className="svc-group">
            <legend>{t('organizations')}</legend>
            {orgs.isError ? (
              <Problem reason={orgs.error} retry={() => void orgs.refetch()} />
            ) : orgs.isPending ? (
              <Loading />
            ) : (
              <>
                <div className="svc-checks">
                  {available.map((org) => (
                    <CheckField
                      key={org.id}
                      checked={selected.includes(org.id)}
                      label={org.name}
                      onChange={() => select(toggled(selected, org.id))}
                      disabled={selected.length >= 100 && !selected.includes(org.id)}
                    />
                  ))}
                  {unavailable.map((id) => (
                    <CheckField
                      key={id}
                      label={t('inactive') + ' · ' + id.slice(0, 8)}
                      checked
                      onChange={() => select(toggled(selected, id))}
                    />
                  ))}
                </div>
                {(!selected.length || unavailable.length > 0) && (
                  <p className="field-hint">{t('orgLimit')}</p>
                )}
              </>
            )}
          </fieldset>
        )}
        <label className="field">
          {t('body')}
          <textarea
            className="control svc-article-body"
            value={body}
            rows={9}
            onChange={(event) => edit(event.target.value)}
            required
            maxLength={50000}
          />
        </label>
        {article?.published_revision_id && <div className="small muted">{t('keep')}</div>}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions svc-button-set">
          <Cancel onClick={close} disabled={save.isPending} />
          <button type="submit" className="button" disabled={!ready || save.isPending}>
            {t('draft')}
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => submit('PUBLISHED')}
            disabled={!ready || save.isPending}
          >
            <Send size={16} aria-hidden />
            {t('publish')}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}
function Withdraw({ article, close }: { article: KnowledgeArticle; close: () => void }) {
  const t = useText(knowledgeText),
    access = useRefreshAccess()
  const { notify } = useSite()
  const save = useCommand(async () => {
    await access()
    close()
    notify(t('ARCHIVED'))
  })
  return (
    <Dialog title={t('archive')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!save.isPending)
            save.mutate({
              path: '/service/articles/' + article.id,
              options: { method: 'PATCH', version: article.version, body: { state: 'ARCHIVED' } },
            })
        }}
      >
        <strong>{article.title}</strong>
        <p>{t('archiveHint')}</p>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit danger busy={save.isPending} icon={Archive}>
            {t('archive')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
type DialogState = { action: 'create' } | { action: 'read' | 'edit' | 'archive'; item: KnowledgeArticle }
export default function ServiceArticles(props: Props) {
  const { portal, project, manage } = props
  const t = useText(knowledgeText),
    base = useText(common),
    shared = useText(serviceText),
    time = useServiceTime()
  const rows = usePages<KnowledgeArticle>(
    '/service/projects/' + project.id + '/articles?portal_id=' + portal.id + '&limit=25',
  )
  const [dialog, open] = useState<DialogState>()
  const close = () => open(undefined)
  if (rows.isError) return <Problem reason={rows.error} retry={() => void rows.refetch()} />
  if (rows.isPending) return <Loading />
  return (
    <section className="svc-stack">
      <header className="svc-between">
        <h2>{shared('articles')}</h2>
        {manage && (
          <button
            type="button"
            className="button primary"
            disabled={!portal.enabled}
            onClick={() => open({ action: 'create' })}
          >
            <Plus size={16} aria-hidden />
            {t('new')}
          </button>
        )}
      </header>
      <p className="small muted">{t('hint')}</p>
      {!rows.items.length ? (
        <Blank icon={BookOpen} title={t('empty')} />
      ) : (
        <>
          <div className="svc-grid">
            {rows.items.map((item) => (
              <article key={item.id} className="svc-panel svc-stack">
                <div className="svc-line">
                  <span
                    className={
                      'badge ' +
                      (item.state === 'PUBLISHED' ? 'positive' : item.state === 'DRAFT' ? 'amber' : '')
                    }
                  >
                    {t(item.state === 'DRAFT' && item.published_revision_id ? 'publishedDraft' : item.state)}
                  </span>
                  <span className="small muted">
                    {t(item.language)} · {t(item.audience)}
                  </span>
                </div>
                <h3>
                  <button className="svc-link" type="button" onClick={() => open({ action: 'read', item })}>
                    {item.title}
                  </button>
                </h3>
                <p className="svc-article-preview svc-text">{item.body}</p>
                <span className="small muted">
                  {t('version')} {item.version} · {time(item.updated_at)}
                </span>
                {manage && (
                  <div className="svc-actions">
                    <button type="button" className="button" onClick={() => open({ action: 'edit', item })}>
                      <Pencil size={15} aria-hidden />
                      {base('edit')}
                    </button>
                    {item.published_revision_id && (
                      <button
                        type="button"
                        className="button plain"
                        onClick={() => open({ action: 'archive', item })}
                      >
                        <Archive size={15} aria-hidden />
                        {t('archive')}
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>
          <More list={rows} />
        </>
      )}
      {dialog?.action === 'read' && (
        <Dialog title={dialog.item.title} onClose={close} size="wide">
          <div className="dialog-form svc-form">
            <span className="small muted">
              {t(dialog.item.state)} · {t(dialog.item.language)} · {t(dialog.item.audience)}
            </span>
            <p className="svc-text">{dialog.item.body}</p>
            <footer className="dialog-actions">
              <button type="button" className="button" onClick={close}>
                {base('close')}
              </button>
            </footer>
          </div>
        </Dialog>
      )}
      {manage && dialog && dialog.action === 'archive' && <Withdraw article={dialog.item} close={close} />}
      {manage && dialog && (dialog.action === 'edit' || dialog.action === 'create') && (
        <EntryEditor
          {...props}
          article={dialog.action === 'create' ? undefined : dialog.item}
          close={close}
        />
      )}
    </section>
  )
}
