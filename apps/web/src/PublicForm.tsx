import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { CircleCheckBig, FileText, Send, ShieldOff } from 'lucide-react'
import { request } from '../../../packages/contracts/src/client.js'
import { questionVisible, type FormSchema } from '../../../packages/contracts/src/forms.js'
import type { DisplayField, FieldValue } from '../../../packages/contracts/src/fields.js'
import { common, useLocale, useText, useTitle } from './locale'
import { useIdentity } from './session'
import { failure, safeReturn } from './identity'
import { LanguageSwitch, Loading, Logo } from './frame'
import { FieldInputs } from './CustomFields'
import { fieldPatch, type Values } from './field-model'
import { Submit } from './ui'
import { formText } from './form-text'
import './styles/forms.css'

function visibleQuestions(schema: FormSchema, draft: Values, zone: string) {
  const fields: DisplayField[] = []
  const answers: Values = {}
  const errors: ReturnType<typeof fieldPatch>['errors'] = {}
  for (const q of schema.questions) {
    if (!questionVisible(q, answers)) continue
    const field: DisplayField = {
      id: q.key,
      name: q.label,
      kind: q.kind,
      value: null,
      position: fields.length,
      required: q.required,
      writable: true,
      options: q.options.map((o) => ({ ...o, active: true })),
    }
    fields.push(field)
    const next = fieldPatch([field], draft, zone)
    Object.assign(errors, next.errors)
    const value = next.body.custom_fields?.[q.key]
    if (value != null)
      answers[q.key] = Array.isArray(value)
        ? q.options.filter((o) => value.includes(o.id)).map((o) => o.id)
        : value
  }
  return { fields, answers, errors }
}
function FormPage({ path, token }: { path: string; token: string | null }) {
  const { session } = useIdentity()
  const { locale } = useLocale()
  const t = useText(formText)
  const base = useText(common)
  const [schema, setSchema] = useState<FormSchema>()
  const previous = useRef<FormSchema | undefined>(undefined)
  const [draft, setDraft] = useState<Values>({})
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const [checked, setChecked] = useState(false)
  const [receipt, setReceipt] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const pending = useRef<{ key: string; body: string } | null>(null)
  const sending = useRef(false)
  const zone = session?.user.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const [, , tenant, form] = path.split('/')
  const api = '/api/v1/tenants/' + tenant + '/forms/' + form
  const headers = () => ({ ...(token !== null && { 'X-Form-Token': token }), 'Accept-Language': locale })
  useTitle(receipt ? t('sent') : (schema?.title ?? t('fill')))
  useEffect(() => {
    if (!safeReturn(path)) {
      setError({ status: 404 })
      setLoading(false)
      return
    }
    const controller = new AbortController()
    const signal = controller.signal
    setLoading(true)
    setError(undefined)
    request<FormSchema>(api, { headers: { ...(token !== null && { 'X-Form-Token': token }) }, signal })
      .then((data) => {
        if (signal.aborted) return
        const old = previous.current
        if (old && old.revision_id !== data.revision_id) {
          // Keep only answers that still refer to the same question.
          const keep = data.questions
            .filter((q) =>
              old.questions.some((o) => o.key === q.key && o.kind === q.kind && o.label === q.label),
            )
            .map((q) => q.key)
          setDraft((values) => Object.fromEntries(Object.entries(values).filter(([k]) => keep.includes(k))))
        }
        previous.current = data
        setSchema(data)
        setChecked(false)
      })
      .catch((reason) => {
        if (!signal.aborted) setError(reason)
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [api, path, token, attempt])
  const { status } = failure(error)
  const unavailable = status === 404 || status === 403
  const schemaState = schema ? visibleQuestions(schema, draft, zone) : undefined
  function update(key: string, value: FieldValue) {
    setDraft((previous) => ({ ...previous, [key]: value }))
    if (status === 422) setError(undefined)
  }
  async function submit() {
    if (!schema || !schemaState || sending.current || receipt || status === 409) return
    setChecked(true)
    if (Object.keys(schemaState.errors).length) {
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>('.request-card [aria-invalid="true"]')?.focus(),
      )
      return
    }
    const body = { revision_id: schema.revision_id, answers: schemaState.answers }
    const signature = JSON.stringify(body)
    if (pending.current?.body !== signature) pending.current = { key: crypto.randomUUID(), body: signature }
    sending.current = true
    setBusy(true)
    setError(undefined)
    try {
      const result = await request<{ receipt: string }>(api + '/submissions', {
        method: 'POST',
        headers: headers(),
        body,
        csrfToken: session?.csrf_token,
        idempotencyKey: pending.current.key,
      })
      setReceipt(result.receipt)
      setDraft({})
      pending.current = null
    } catch (reason) {
      setError(reason)
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  const reload = (
    <button type="button" className="button" onClick={() => setAttempt((v) => v + 1)}>
      {t('refresh')}
    </button>
  )
  if (receipt)
    return (
      <section className="request-result" role="status">
        <CircleCheckBig aria-hidden size={40} />
        <h1>{t('sent')}</h1>
        <p className="muted">{t('keep')}</p>
        <div className="request-receipt">
          <span>{t('receipt')}</span>
          <code>{receipt}</code>
        </div>
      </section>
    )
  if (loading) return <Loading />
  if (unavailable)
    return (
      <section className="request-result">
        <ShieldOff className="muted" aria-hidden size={32} />
        <h1>{t('unavailable')}</h1>
        <p className="muted">{t('unavailableHint')}</p>
        {!session && !token && (
          <Link to="/login" state={{ next: safeReturn(path) }} className="button primary">
            {t('login')}
          </Link>
        )}
      </section>
    )
  if (!schemaState || !schema)
    return (
      <div className="request-result">
        <p role="alert">{status === 409 ? t('updated') : base('unavailable')}</p>
        {reload}
      </div>
    )
  return (
    <>
      <header className="request-header">
        <span>
          <FileText size={16} aria-hidden />
          {t('fill')}
        </span>
        <h1>{schema.title}</h1>
        <p className="small muted">{t('prompt')}</p>
      </header>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <fieldset className="request-fields" disabled={busy}>
          <legend className="sr-only">{t('fill')}</legend>
          <FieldInputs
            model={{ ...schemaState, zone, draft, update }}
            checked={checked}
            error={error}
            formLegend={t('questions')}
          />
        </fieldset>
        {!!error && (
          <p className="note error" role="alert">
            {t(
              status === 409 ? 'updated' : status === 422 ? 'invalid' : status === 429 ? 'limited' : 'retry',
            )}
          </p>
        )}
        <div className="request-action">
          {status === 409 ? (
            reload
          ) : (
            <Submit busy={busy} icon={Send}>
              {t('submit')}
            </Submit>
          )}
        </div>
      </form>
    </>
  )
}

export default function PublicForm() {
  const location = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    // Reopening the same link may only change the fragment and leave the
    // history key unchanged. Start a new read instead of reusing a receipt.
    function revisit(event: HashChangeEvent) {
      const next = new URL(event.newURL)
      if (next.pathname === location.pathname && next.hash.startsWith('#token='))
        navigate(next.pathname + next.hash, { replace: true })
    }
    window.addEventListener('hashchange', revisit)
    return () => window.removeEventListener('hashchange', revisit)
  }, [location.pathname, navigate])
  const { tenant, form } = useParams()
  const { session } = useIdentity()
  const token = new URLSearchParams(location.hash.slice(1)).get('token')
  const path = '/forms/' + tenant + '/' + form
  // Keep the capability only in the mounted route. It must not enter request
  // URLs, browser history, persistent storage or query cache keys.
  useLayoutEffect(() => {
    if (location.hash || location.search)
      window.history.replaceState(window.history.state, '', location.pathname)
  }, [location])
  return (
    <div className="request-page">
      <header className="request-brand">
        <Logo />
        <LanguageSwitch />
      </header>
      <main className="request-card">
        <FormPage key={location.key + path + (session?.user.id ?? '')} path={path} token={token} />
      </main>
    </div>
  )
}
