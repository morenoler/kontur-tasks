import { Bell } from 'lucide-react'
import { useState } from 'react'
import {
  notificationEvents,
  recipientGroups,
  readRules,
  type NotificationRules,
  type NotificationEvent,
  type RecipientGroup,
} from '../../../packages/contracts/src/notification-rules.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { common, useText } from './locale'
import { errorKey } from './organization'
import { projectText } from './project-text'
import { useCommand, useInvalidate, useSite } from './work-context'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import './styles/recipients.css'

const copy = {
  title: ['Уведомления проекта', 'Project notifications'],
  setup: ['Настроить получателей', 'Choose recipients'],
  count: ['Событий с правилами', 'Events with rules'],
  hint: [
    'Наблюдатели и упомянутые пользователи получают сообщения отдельно от этих правил. Автор действия пропускается. На одно событие придёт одно уведомление.',
    'Watchers and mentioned users are included independently. The actor is skipped. Each event produces at most one notification per recipient.',
  ],
  explanation: [
    'Уведомления получат только пользователи с доступом к задаче. Личные настройки можно изменить в профиле.',
    'Only people with access to the issue can be notified. Personal preferences are available in the profile.',
  ],
  rebase: ['Совместить с моими изменениями', 'Merge with my changes'],
  reload: ['Обновить проект', 'Refresh project'],
  latest: ['Изменения на сервере', 'Server changes'],
  nobody: ['Нет дополнительных получателей', 'No additional recipients'],
  CREATED: ['Создание задачи', 'Issue creation'],
  UPDATED: ['Изменение полей', 'Field changes'],
  TRANSITIONED: ['Переходы по статусам', 'Status changes'],
  COMMENTED: ['Комментарии', 'Comments'],
  LINKED: ['Связи задач', 'Issue links'],
  WORKLOGGED: ['Трудозатраты', 'Work logs'],
  ATTACHED: ['Вложения', 'Attachments'],
  ASSIGNEE: ['Исполнитель', 'Assignee'],
  REPORTER: ['Заявитель', 'Reporter'],
  CREATOR: ['Автор задачи', 'Issue creator'],
  PARTICIPANTS: ['Участники обсуждения', 'Discussion participants'],
  APPROVERS: ['Согласующие', 'Approvers'],
} as const

function members(rules: NotificationRules, event: NotificationEvent) {
  return rules[event] ?? []
}
function selected(rules: NotificationRules, event: NotificationEvent, group: RecipientGroup) {
  return members(rules, event).includes(group)
}
function configured(project: ProjectDetail) {
  return readRules(project.settings.notifications)
}

function EditRecipients({ project, close }: { project: ProjectDetail; close: () => void }) {
  const t = useText(copy),
    base = useText(common),
    projects = useText(projectText)
  const { notify } = useSite()
  const invalidate = useInvalidate()
  const [initial, setInitial] = useState(project)
  const [draft, setDraft] = useState(() => configured(project))
  const original = configured(initial),
    current = configured(project)
  const changed = JSON.stringify(original) !== JSON.stringify(draft)
  const save = useCommand(async () => {
    await invalidate('/projects', '/audit')
    close()
    notify(projects('projectSaved'))
  })
  const stale = initial.version !== project.version || errorKey(save.error) === 'stale'
  const same = initial.version === project.version
  function change(event: NotificationEvent, group: RecipientGroup, checked: boolean) {
    const groups = recipientGroups.filter((g) => (g === group ? checked : selected(draft, event, g)))
    setDraft(readRules({ ...draft, [event]: groups }))
  }
  function merge() {
    if (same) {
      void invalidate('/projects')
      return
    }
    const result: NotificationRules = {}
    for (const event of notificationEvents) {
      result[event] = recipientGroups.filter((g) => {
        const chosen = selected(draft, event, g)
        return chosen === selected(original, event, g) ? selected(current, event, g) : chosen
      })
    }
    setDraft(readRules(result))
    setInitial(project)
    save.reset()
  }
  const allowed = changed && !stale && !save.isPending
  return (
    <Dialog title={t('title')} onClose={close} busy={save.isPending} size="wide">
      <form
        className="dialog-form"
        onKeyDownCapture={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (allowed)
            save.mutate({
              path: '/projects/' + project.id,
              options: { method: 'PATCH', version: initial.version, body: { notifications: draft } },
            })
        }}
      >
        <p className="muted small">{t('hint')}</p>
        <div className="recipient-groups">
          {notificationEvents.map((event) => (
            <fieldset key={event} disabled={save.isPending}>
              <legend>{t(event)}</legend>
              {recipientGroups.map((group) => (
                <label key={group}>
                  <input
                    type="checkbox"
                    checked={selected(draft, event, group)}
                    onChange={(e) => change(event, group, e.target.checked)}
                  />
                  {t(group)}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
        {stale ? (
          <Problem reason={{ status: 412 }}>
            <strong>{t('latest')}</strong>
            {notificationEvents
              .filter((event) => members(current, event).join() !== members(original, event).join())
              .map((event) => (
                <div key={event}>
                  {t(event)} ·{' '}
                  {members(current, event)
                    .map((g) => t(g))
                    .join(', ') || t('nobody')}
                </div>
              ))}
          </Problem>
        ) : (
          save.error && <Problem reason={save.error} />
        )}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          {stale && !save.isPending ? (
            <button type="button" className="button" onClick={merge}>
              {t(same ? 'reload' : 'rebase')}
            </button>
          ) : (
            <Submit busy={save.isPending} disabled={!allowed}>
              {base('save')}
            </Submit>
          )}
        </div>
      </form>
    </Dialog>
  )
}

export function ProjectNotifications({ project }: { project: ProjectDetail }) {
  const t = useText(copy)
  const [open, setOpen] = useState(false)
  return (
    <section className="project-section">
      <header>
        <h2>{t('title')}</h2>
        <button type="button" className="button compact" onClick={() => setOpen(true)}>
          <Bell size={16} aria-hidden />
          {t('setup')}
        </button>
      </header>
      <p className="small muted">{t('explanation')}</p>
      <span className="badge">
        {t('count')} · {Object.keys(configured(project)).length}
      </span>
      {open && <EditRecipients project={project} close={() => setOpen(false)} />}
    </section>
  )
}
