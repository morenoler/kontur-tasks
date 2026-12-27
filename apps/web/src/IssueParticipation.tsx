import { Eye, EyeOff, ThumbsUp } from 'lucide-react'
import type { IssueDetail } from '../../../packages/contracts/src/types.js'
import { useText } from './locale'
import { Problem } from './ui'
import { useCommand, useInvalidate } from './work-context'

const copy = {
  watch: ['Наблюдать', 'Watch'],
  unwatch: ['Не наблюдать', 'Stop watching'],
  vote: ['Голосовать', 'Vote'],
  unvote: ['Снять голос', 'Remove vote'],
  votes: ['Голосов', 'Votes'],
} as const

export function IssueParticipation({ issue }: { issue: IssueDetail }) {
  const t = useText(copy)
  const invalidate = useInvalidate()
  const save = useCommand(async () => {
    await invalidate('/issues/')
  })
  const Watch = issue.watching ? EyeOff : Eye
  function send(action: 'watch' | 'vote', enabled: boolean) {
    if (!save.isPending)
      save.mutate({
        path: '/issues/' + issue.id + '/' + action,
        options: { method: 'PUT', body: { enabled } },
      })
  }
  return (
    <>
      {issue.permissions.includes('issue.watch') && (
        <button
          type="button"
          className="button compact"
          aria-pressed={issue.watching}
          aria-disabled={save.isPending}
          onClick={() => send('watch', !issue.watching)}
        >
          <Watch size={16} aria-hidden />
          {t(issue.watching ? 'unwatch' : 'watch')}
        </button>
      )}
      {issue.permissions.includes('issue.vote') ? (
        <button
          type="button"
          className="button compact"
          aria-pressed={issue.voted}
          aria-disabled={save.isPending}
          onClick={() => send('vote', !issue.voted)}
        >
          <ThumbsUp size={15} aria-hidden />
          {t(issue.voted ? 'unvote' : 'vote')}{' '}
          <span className="badge" aria-live="polite">
            {issue.vote_count}
          </span>
        </button>
      ) : (
        <span className="small muted" aria-live="polite">
          {t('votes')} · {issue.vote_count}
        </span>
      )}
      {save.error && (
        <Problem
          reason={save.error}
          retry={() => {
            if (save.variables && !save.isPending) save.mutate(save.variables)
          }}
        />
      )}
    </>
  )
}
