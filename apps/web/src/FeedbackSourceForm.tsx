import { useState } from 'react'
import type { FeedbackSource } from '../../../packages/contracts/src/feedback.js'
import { useText } from './locale'
import { useCommand, useSite } from './work-context'
import { InputField } from './service-common'
import { MemberChoice, useDiscoveryRefresh } from './DiscoveryControls'
import { Dialog, Cancel, Submit, Problem } from './ui'
import { failure } from './identity'
import { feedbackText } from './feedback-text'
import { inboxPath } from './feedback-model'

export default function FeedbackSourceForm({
  project,
  close,
  created,
}: {
  project: string
  close: () => void
  created: (source: FeedbackSource) => void
}) {
  const { session } = useSite()
  const t = useText(feedbackText)
  const [name, enter] = useState('')
  const [owner_id, select] = useState(session.user.id)
  const refresh = useDiscoveryRefresh()
  const save = useCommand<FeedbackSource>(async (source) => {
    await refresh()
    created(source)
  })
  return (
    <Dialog title={t('newSource')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate({
            path: inboxPath(project) + '/sources',
            options: { method: 'POST', body: { name: name.trim(), owner_id } },
          })
        }}
      >
        <p>{t('sourceHint')}</p>
        <InputField label={t('sourceName')} focus value={name} onChange={enter} required maxLength={120} />
        <MemberChoice
          project={project}
          label={t('sourceOwner')}
          value={owner_id}
          onChange={select}
          current={{ id: session.user.id, name: session.user.name }}
        />
        {save.isError && (
          <Problem reason={save.error}>
            {failure(save.error).status === 409 ? t('duplicateSource') : undefined}
          </Problem>
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!name.trim() || !owner_id}>
            {t('register')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}
