import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Headphones, MessagesSquare, RefreshCw, Send } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { PortalCatalog } from '../../../packages/contracts/src/service.js'
import type { DialogueReceipt, PortalDialogue } from '../../../packages/contracts/src/portal-dialogues.js'
import { useSite, useCommand } from './work-context'
import { useText } from './locale'
import { serviceText } from './service-text'
import { dialogueText } from './dialogue-text'
import { failure } from './identity'
import { Loading } from './frame'
import { Problem, Submit } from './ui'
import { Creation } from './PortalForms'
import { History, KeepUntil } from './DialogueHistory'

type Props = { route: string; catalog: PortalCatalog }
type Service = Props['catalog']['services'][number]
const waiting = (state: PortalDialogue['state']) => state === 'QUEUED' || state === 'RUNNING'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

function Heading({ route, name }: { route: string; name?: string }) {
  const t = useText(dialogueText)
  const service = useText(serviceText)
  const { path } = useSite()
  return (
    <header className="svc-stack">
      <Link className="support-cite" to={path(route)}>
        <ArrowLeft aria-hidden size={16} />
        {service('catalog')}
      </Link>
      <div className="support-title">
        <span className="portal-mark">
          <MessagesSquare size={21} aria-hidden />
        </span>
        <div>
          <h1>{t('title')}</h1>
          {name && <p className="muted">{name}</p>}
        </div>
      </div>
    </header>
  )
}

function Question({
  route,
  service,
  dialogue,
  refresh,
}: {
  route: string
  service?: Service
  dialogue?: PortalDialogue
  refresh: () => void | Promise<unknown>
}) {
  const navigate = useNavigate()
  const { path } = useSite()
  const t = useText(dialogueText)
  const [question, write] = useState('')
  const command = useCommand<DialogueReceipt>(async (result) => {
    write('')
    if (dialogue) await refresh()
    else navigate(path(route + '/dialogues/' + result.id), { replace: true })
  })
  const valid = !!question.trim() && question.length <= 1500
  return (
    <form
      className="svc-stack svc-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (!valid || command.isPending) return
        if (dialogue)
          command.mutate({
            path: route + '/dialogues/' + dialogue.id + '/messages',
            options: {
              method: 'POST',
              body: { question },
              version: dialogue.version,
            },
          })
        else if (service)
          command.mutate({
            path: route + '/dialogues',
            options: {
              method: 'POST',
              body: { question, request_type_id: service.id, form_revision_id: service.form.revision_id },
            },
          })
      }}
    >
      <label className="field">
        {t(dialogue ? 'again' : 'question')}
        <textarea
          className="control"
          rows={dialogue ? 2 : 4}
          value={question}
          maxLength={1500}
          required
          aria-describedby="support-question-hint"
          onChange={(event) => write(event.target.value)}
          disabled={command.isPending}
          placeholder={t('example')}
        />
      </label>
      <div className="support-note">
        <p id="support-question-hint" className="field-hint">
          {t(dialogue ? 'follow' : 'privacy')}
        </p>
        <span className="field-hint">{question.length} / 1500</span>
      </div>
      {command.isError && <Problem reason={command.error} retry={() => void refresh()} />}
      <Submit busy={command.isPending} disabled={!valid} icon={Send}>
        {t('send')}
      </Submit>
    </form>
  )
}

export function AskPage({ route, catalog, refresh }: Props & { refresh: () => void }) {
  const { typeId } = useParams()
  const { path } = useSite()
  const t = useText(dialogueText)
  const selected = catalog.services.find((item) => item.id === typeId)
  return (
    <section className="support-chat svc-stack">
      <Heading route={route} name={selected?.name} />
      {!selected ? (
        <Problem reason={{ status: 404 }} />
      ) : (
        <>
          {selected.can_ask ? (
            <div className="svc-panel svc-stack">
              <p>{t('intro')}</p>
              <Question key={selected.id} route={route} service={selected} refresh={refresh} />
            </div>
          ) : (
            <p role="status">{t('UNAVAILABLE')}</p>
          )}
          <Link className="support-cite" to={path(route + '/new/' + selected.id)}>
            <Headphones aria-hidden size={17} />
            {t('manual')}
          </Link>
        </>
      )}
    </section>
  )
}

export function DialoguePage({ route, catalog }: Props) {
  const { dialogueId = '' } = useParams()
  const { key, api, path } = useSite()
  const t = useText(dialogueText)
  const endpoint = route + '/dialogues/' + encodeURIComponent(dialogueId)
  const valid = uuid.test(dialogueId)
  const state = useQuery({
    queryKey: [...key, endpoint],
    enabled: valid,
    queryFn: ({ signal }) => api.request<PortalDialogue>(endpoint, { signal }),
    gcTime: 0,
    refetchInterval: (q) => {
      const data = q.state.data
      if (!data || q.state.error) return false
      return waiting(data.state) ? 1400 : data.state === 'ANSWERED' ? 5000 : 15000
    },
  })
  const dialogue = state.data
  const refresh = () => void state.refetch()
  const transfer = useCommand(async () => {
    await state.refetch()
  })
  const service = catalog.services.find((item) => item.id === dialogue?.request_type_id)
  const status = failure(state.error).status
  if (!valid || status === 404 || status === 403)
    return (
      <section className="support-chat svc-stack">
        <Heading route={route} />
        <p role="alert">{t('expired')}</p>
      </section>
    )
  if (!dialogue) return state.isError ? <Problem reason={state.error} retry={refresh} /> : <Loading />
  const pending = waiting(dialogue.state)
  const { request, draft, reason } = dialogue
  return (
    <section className="support-chat svc-stack">
      <Heading route={route} name={draft?.name ?? service?.name} />
      {state.isError && <Problem reason={state.error} retry={refresh} />}
      {request ? (
        <div className="svc-panel svc-stack">
          <h2>{t('done')}</h2>
          <Link className="support-cite" to={path(route + '/requests/' + request.id)}>
            {t('open')} · {request.key}
          </Link>
        </div>
      ) : draft && reason ? (
        <div className="svc-stack">
          <p role="status" className="support-status">
            {t(reason)}
          </p>
          <Creation
            key={dialogue.id}
            route={route}
            service={{ ...draft, id: dialogue.request_type_id }}
            dialogue={dialogue}
            refresh={refresh}
            canUpload={catalog.can_upload}
          />
        </div>
      ) : (
        <>
          <div className="svc-panel svc-stack">
            {!state.isError && <History turns={dialogue.turns} route={route} />}
            {pending && (
              <div className="support-status" role="status">
                <RefreshCw aria-hidden size={16} />
                {t('waiting')}
              </div>
            )}
            <KeepUntil date={dialogue.purge_after} />
            {transfer.isError && <Problem reason={transfer.error} retry={refresh} />}
            <div className="svc-line">
              <button
                className="button"
                type="button"
                disabled={transfer.isPending}
                onClick={() =>
                  transfer.mutate({
                    path: endpoint + '/transfer',
                    options: { method: 'POST', version: dialogue.version, body: {} },
                  })
                }
              >
                <Headphones size={16} aria-hidden />
                {t('transfer')}
              </button>
            </div>
          </div>
          {!pending && !state.isError && (
            <div className="svc-panel">
              <Question route={route} dialogue={dialogue} refresh={state.refetch} />
            </div>
          )}
        </>
      )}
    </section>
  )
}
