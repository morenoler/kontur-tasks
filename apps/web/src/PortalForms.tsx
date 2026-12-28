import { Send } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { FormSchema } from '../../../packages/contracts/src/forms.js'
import type {
  PortalCatalog,
  PortalCreation,
  PortalForm,
  PortalRequest,
} from '../../../packages/contracts/src/service.js'
import type { FieldValue } from '../../../packages/contracts/src/fields.js'
import { useSite, useCommand, useInvalidate } from './work-context'
import { FieldInputs } from './CustomFields'
import { visibleQuestions } from './form-values'
import type { Values } from './field-model'
import { Answers } from './ServiceAnswers'
import { FilePicker, useServiceFiles } from './ServiceFiles'
import { Suggestions } from './PortalKnowledge'
import { failure } from './identity'
import { common, useText } from './locale'
import { serviceText } from './service-text'
import { Problem, Submit } from './ui'

function useQuestions(form: FormSchema) {
  const { session } = useSite()
  const zone = session.user.timezone
  const [draft, setDraft] = useState<Values>({})
  const [checked, check] = useState(false)
  const { answers, fields, errors } = visibleQuestions(form, draft, zone)
  const update = (key: string, value: FieldValue) => setDraft((previous) => ({ ...previous, [key]: value }))
  return {
    answers,
    valid: !Object.keys(errors).length,
    checked,
    check,
    model: { fields, draft, errors, zone, update },
  }
}

function Creation({
  route,
  service,
  canUpload,
  refresh,
}: {
  route: string
  service: PortalCatalog['services'][number]
  canUpload: boolean
  refresh: () => void
}) {
  const { path, notify } = useSite()
  const navigate = useNavigate()
  const t = useText(serviceText)
  const base = useText(common)
  const refreshLists = useInvalidate()
  const { form } = service
  const [review, setReview] = useState(false)
  const fields = useQuestions(form)
  const files = useServiceFiles({ portal: route, form_revision_id: form.revision_id })
  const submit = useCommand<PortalRequest>(async (result) => {
    await refreshLists(route + '/requests')
    notify(t('submitted'))
    navigate(path(route + '/requests/' + result.id), { replace: true })
  })
  const stale = failure(submit.error).code === 'FORM_CHANGED'
  const subject = fields.answers[service.summary_key]
  return (
    <section className="svc-panel svc-stack">
      <Link to={path(route)}>← {t('catalog')}</Link>
      <h1>{service.name}</h1>
      <form
        className="svc-stack svc-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          fields.check(true)
          if (submit.isPending || !files.ready || !fields.valid || stale) {
            event.currentTarget.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
            return
          }
          if (!review) {
            setReview(true)
            return
          }
          const body: PortalCreation = {
            request_type_id: service.id,
            form_revision_id: form.revision_id,
            answers: fields.answers,
            attachment_ids: files.ids,
          }
          submit.mutate({ path: route + '/requests', options: { method: 'POST', body } })
        }}
      >
        {review ? (
          <>
            <p>{t('reviewHint')}</p>
            <Answers form={form} answers={fields.answers} />
          </>
        ) : (
          <>
            <FieldInputs
              model={fields.model}
              checked={fields.checked}
              error={submit.error}
              formLegend={t('questions')}
            />
            <Suggestions route={route} subject={typeof subject === 'string' ? subject : ''} />
          </>
        )}
        {canUpload && <FilePicker files={files} preview={review} disabled={submit.isPending} />}
        {stale ? (
          <div className="note warning" role="alert">
            <p>{t('formChanged')}</p>
            <button
              className="button"
              type="button"
              onClick={() => {
                submit.reset()
                setReview(false)
                refresh()
              }}
            >
              {t('refreshForm')}
            </button>
          </div>
        ) : (
          submit.isError && <Problem reason={submit.error} />
        )}
        <footer className="svc-line">
          {review && (
            <button
              type="button"
              className="button"
              disabled={submit.isPending}
              onClick={() => setReview(false)}
            >
              {base('edit')}
            </button>
          )}
          <Submit busy={submit.isPending} disabled={!files.ready || stale} icon={review ? Send : undefined}>
            {t(review ? 'send' : 'review')}
          </Submit>
        </footer>
      </form>
    </section>
  )
}
export function RequestForm({
  route,
  catalog,
  refresh,
}: {
  route: string
  catalog: PortalCatalog
  refresh: () => void
}) {
  const { typeId } = useParams()
  const service = catalog.services.find((s) => s.id === typeId)
  if (!service || !catalog.can_create) return <Problem reason={{ status: 404 }} />
  return (
    <Creation
      key={service.id + service.form.revision_id}
      route={route}
      service={service}
      canUpload={catalog.can_upload}
      refresh={refresh}
    />
  )
}

function ExtraAnswers({ item, route }: { item: PortalForm; route: string }) {
  const t = useText(serviceText)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const fields = useQuestions(item.form)
  const save = useCommand(async () => {
    await refresh(route, '/service/queues')
    notify(t('answered'))
  })
  return (
    <form
      className="svc-stack svc-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        fields.check(true)
        if (fields.valid && !save.isPending)
          save.mutate({
            path: route + '/forms/' + item.id + '/answers',
            options: { method: 'POST', version: item.version, body: { answers: fields.answers } },
          })
      }}
    >
      <FieldInputs
        model={fields.model}
        checked={fields.checked}
        error={save.error}
        formLegend={t('questions')}
      />
      {save.isError && <Problem reason={save.error} retry={() => void refresh(route)} />}
      <Submit busy={save.isPending}>{t('sendForm')}</Submit>
    </form>
  )
}

export function AttachedForms({
  forms,
  route,
}: {
  forms: (PortalForm & { visibility?: 'SHARED' | 'INTERNAL' })[]
  route: string
}) {
  const t = useText(serviceText)
  if (!forms.length) return null
  return (
    <section className="svc-stack">
      <h3>{t('extraForms')}</h3>
      {forms.map((item) => (
        <details className="svc-panel" key={item.id}>
          <summary>
            {item.form.title}
            {item.visibility
              ? ' · ' + t(item.visibility === 'SHARED' ? 'forCustomer' : 'forTeam')
              : ''} · {t(item.answers ? 'answered' : 'waiting')}
          </summary>
          {item.answers ? (
            <Answers form={item.form} answers={item.answers} />
          ) : (
            item.can_answer && <ExtraAnswers key={item.version} item={item} route={route} />
          )}
        </details>
      ))}
    </section>
  )
}
