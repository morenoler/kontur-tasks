import { Check, CircleAlert } from 'lucide-react'
import { useState, useEffect } from 'react'
import type { SandboxPreview, SandboxPublished } from '../../../packages/contracts/src/sandbox.js'
import { useLocale, useText } from './locale'
import { formatDate } from './projects'
import { canPublish } from './sandbox-model'
import { sandboxText } from './sandbox-text'
import { workflowText } from './workflow-text'
import { Problem, Submit } from './ui'
import { useCommand, useSite, useRefreshAccess } from './work-context'

export function SandboxReview({
  report,
  projectKey,
  onPublished,
  lock,
}: {
  report: SandboxPreview
  projectKey: string
  onPublished: (data: SandboxPublished) => void
  lock: (saving: boolean) => void
}) {
  const {
    session: { user },
    notify,
  } = useSite()
  const { locale } = useLocale()
  const t = useText(sandboxText)
  const w = useText(workflowText)
  const sync = useRefreshAccess()
  const [accepted, toggle] = useState(false)
  const [expired, expire] = useState(() => Date.parse(report.expires_at) <= Date.now())
  useEffect(() => {
    const timer = window.setTimeout(
      () => expire(true),
      Math.max(0, Date.parse(report.expires_at) - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [report.expires_at])
  const publish = useCommand<SandboxPublished>(async (result) => {
    onPublished(result)
    await sync()
    notify(t('result'))
  })
  const Icon = report.valid ? Check : CircleAlert
  const ready = accepted && report.valid && !expired && !report.missing.length && !report.errors.length
  function message(code: string) {
    if (Object.hasOwn(sandboxText, code)) return t(code as keyof typeof sandboxText)
    if (Object.hasOwn(workflowText, code)) return w(code as keyof typeof workflowText)
    return code
  }
  return (
    <section className="sandbox-review">
      <h2>
        <Icon size={18} aria-hidden />
        {t(report.valid ? 'valid' : 'invalidPlan')}
      </h2>
      <dl>
        {(['workflow', 'roles', 'navigation'] as const).map((item) => (
          <div key={item}>
            <dt>{t(item)}</dt>
            <dd>{t(report.changes[item] ? 'changed' : 'unchanged')}</dd>
          </div>
        ))}
      </dl>
      {!!report.warnings.length && (
        <ul className="note warning">
          {report.warnings.map((item) => (
            <li key={item}>{t(item)}</li>
          ))}
        </ul>
      )}
      {!!report.errors.length && (
        <ul className="note warning" role="alert">
          {report.errors.map(({ code, field }, i) => (
            <li key={i}>
              {message(code)} · <code>{field}</code>
            </li>
          ))}
        </ul>
      )}
      {!!report.missing.length && <p role="alert">{t('replaceHint')}</p>}
      {report.valid && (
        <form
          className="sandbox-confirm"
          onSubmit={(e) => {
            e.preventDefault()
            if (!canPublish(report, accepted, Date.now()) || publish.isPending) return
            lock(true)
            publish.mutate(
              {
                path: '/sandbox/' + report.id + '/publish',
                options: { method: 'POST', version: report.version, body: { confirm: true } },
              },
              { onSettled: () => lock(false) },
            )
          }}
        >
          {expired ? (
            <p className="note warning" role="alert">
              {t('expired')}
            </p>
          ) : (
            <p className="small muted">
              {t('expires')} ·{' '}
              <time dateTime={report.expires_at}>
                {formatDate(report.expires_at, locale, user.timezone, true)}
              </time>
            </p>
          )}
          <label>
            <input
              type="checkbox"
              checked={accepted}
              disabled={expired || publish.isPending}
              onChange={(e) => toggle(e.target.checked)}
            />
            <span>
              {t('confirm')} <b>{projectKey}</b>
            </span>
          </label>
          {publish.isError && <Problem reason={publish.error} />}
          <Submit disabled={!ready} busy={publish.isPending} icon={Check}>
            {t('publish')}
          </Submit>
        </form>
      )}
    </section>
  )
}
