import { BookOpen, MessagesSquare } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { DialogueTranscript } from '../../../packages/contracts/src/portal-dialogues.js'
import { useText } from './locale'
import { useSite } from './work-context'
import { useServiceTime, useServiceQuery } from './service-common'
import { Problem } from './ui'
import { dialogueText } from './dialogue-text'
import './styles/dialogue.css'

export function History({
  turns,
  route,
  select,
  chosen,
}: {
  turns: DialogueTranscript['turns']
  route?: string
  select?: (id: string, on: boolean) => void
  chosen?: string[]
}) {
  const t = useText(dialogueText)
  const time = useServiceTime()
  const { path } = useSite()
  return (
    <ol className="support-history" aria-label={t('turns')}>
      {turns.map(({ id, question, answer, created_at }, i) => (
        <li key={id}>
          <div className="support-byline">
            <strong>{t(route ? 'user' : 'customer')}</strong>
            <time dateTime={created_at}>{time(created_at)}</time>
          </div>
          <p className="support-question">{question}</p>
          {answer && (
            <div className="support-answer">
              <blockquote>{answer.quote}</blockquote>
              {route ? (
                <Link className="support-cite" to={path(route + '/articles/' + answer.article_id)}>
                  <BookOpen size={16} aria-hidden />
                  <span>
                    {t('source')} · {answer.title}
                  </span>
                </Link>
              ) : (
                <span className="field-hint">
                  {t('from')} · {answer.title}
                </span>
              )}
            </div>
          )}
          {select && (
            <label className="support-check">
              <input
                type="checkbox"
                checked={chosen?.includes(id) ?? false}
                onChange={(e) => select(id, e.target.checked)}
              />
              {t('share')} {i + 1}
            </label>
          )}
        </li>
      ))}
    </ol>
  )
}

export function KeepUntil({ date }: { date: string }) {
  const t = useText(dialogueText)
  const time = useServiceTime()
  return (
    <p className="field-hint">
      {t('keep')} <time dateTime={date}>{time(date)}</time>
    </p>
  )
}

export function SharedDialogue({ id }: { id: string }) {
  const t = useText(dialogueText)
  const result = useServiceQuery<DialogueTranscript>('/service/requests/' + id + '/dialogue', true, 30000)
  if (result.isError) return <Problem reason={result.error} retry={() => void result.refetch()} />
  if (!result.data?.turns.length) return null
  return (
    <details className="svc-panel support-shared">
      <summary>
        <MessagesSquare size={16} aria-hidden /> {t('shared')}
      </summary>
      <History turns={result.data.turns} />
      {result.data.purge_after && <KeepUntil date={result.data.purge_after} />}
    </details>
  )
}
