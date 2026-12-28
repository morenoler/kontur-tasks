import { useState } from 'react'
import type {
  CustomerOrg,
  CustomerProfile,
  ExtraForm,
  ServiceRequest,
  ServiceShare,
} from '../../../packages/contracts/src/service.js'
import type { FormInfo } from '../../../packages/contracts/src/forms.js'
import type { KnowledgeArticle } from '../../../packages/contracts/src/service-knowledge.js'
import { common, useText } from './locale'
import { agentText } from './agent-text'
import { serviceText } from './service-text'
import { useCommand, useInvalidate, usePages, useSite } from './work-context'
import { CheckField, SelectField, toggled, useServiceQuery } from './service-common'
import { Problem, Submit, More } from './ui'
import { Loading } from './frame'
import { FeatureGate } from './features'
import { AttachedForms } from './PortalForms'

type Props = { item: ServiceRequest }
function Access({ item }: Props) {
  const t = useText(serviceText)
  const labels = useText(agentText)
  const base = useText(common)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const [selected, setSelected] = useState(false)
  const [members, setMembers] = useState(item.participant_ids)
  const [organization, setOrg] = useState(item.shared_org_id ?? '')
  const path = '/service/portals/' + item.portal_id
  const people = usePages<CustomerProfile>(path + '/profiles?limit=100', selected)
  const groups = useServiceQuery<{ data: CustomerOrg[] }>(
    path + '/organizations',
    selected && !!people.data?.pages[0]?.data[0]?.writable.includes('organizations'),
  )
  const organizations =
    groups.data?.data.filter((group) => group.active && group.user_ids.includes(item.requester.id)) ?? []
  const save = useCommand(async () => {
    await refresh('/service/requests')
    notify(labels('saved'))
  })
  return (
    <details className="svc-panel" onToggle={(event) => setSelected(event.currentTarget.open)}>
      <summary>
        {t('share')} · {item.participant_ids.length}
      </summary>
      <form
        className="svc-stack svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (!save.isPending && people.isSuccess) {
            const body: ServiceShare = { participant_ids: members, shared_org_id: organization || null }
            save.mutate({
              path: '/service/requests/' + item.id + '/share',
              options: { method: 'PUT', version: item.version, body },
            })
          }
        }}
      >
        <p className="field-hint">{labels('permissions')}</p>
        <strong>{t('participants')}</strong>
        {people.isError ? (
          <Problem reason={people.error} retry={() => void people.refetch()} />
        ) : people.isPending ? (
          <Loading />
        ) : (
          <>
            {people.items
              .filter(
                (row) => row.user_id !== item.requester.id && (row.active || members.includes(row.user_id)),
              )
              .map((row) => (
                <CheckField
                  key={row.id}
                  label={row.name + ' · ' + row.email}
                  checked={members.includes(row.user_id)}
                  disabled={!members.includes(row.user_id) && members.length >= 100}
                  onChange={() => setMembers(toggled(members, row.user_id))}
                />
              ))}
            <More list={people} />
          </>
        )}
        {(organizations.length > 0 || !!item.shared_org_id) && (
          <SelectField label={t('organization')} value={organization} onChange={setOrg}>
            <option value="">{t('private')}</option>
            {item.shared_org_id && !organizations.some((group) => group.id === item.shared_org_id) && (
              <option value={item.shared_org_id}>{labels('hiddenOrg')}</option>
            )}
            {organizations.map((group) => (
              <option key={group.id} value={group.id}>
                {group.name}
              </option>
            ))}
          </SelectField>
        )}
        {save.isError && <Problem reason={save.error} retry={() => void refresh('/service/requests')} />}
        <Submit busy={save.isPending} disabled={!people.isSuccess}>
          {base('save')}
        </Submit>
      </form>
    </details>
  )
}
function AttachForm({ item }: Props) {
  const t = useText(serviceText)
  const labels = useText(agentText)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const [open, setOpen] = useState(false)
  const [revision, setRevision] = useState('')
  const [visibility, setVisibility] = useState<ExtraForm['visibility']>('INTERNAL')
  const forms = usePages<FormInfo>('/projects/' + item.project_id + '/forms?limit=100', open)
  const options = forms.items.filter((form) => form.current_revision_id && form.published_mode === 'MEMBERS')
  const save = useCommand(async () => {
    setRevision('')
    setVisibility('INTERNAL')
    await refresh('/service/requests')
    notify(labels('formAdded'))
  })
  const allowed = visibility === 'SHARED' ? item.can_reply : item.can_note
  return (
    <details className="svc-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t('addForm')}</summary>
      {forms.isError ? (
        <Problem reason={forms.error} retry={() => void forms.refetch()} />
      ) : forms.isPending ? (
        <Loading />
      ) : (
        <form
          className="svc-stack svc-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (!save.isPending && revision && allowed)
              save.mutate({
                path: '/service/requests/' + item.id + '/forms',
                options: {
                  method: 'POST',
                  version: item.version,
                  body: { form_revision_id: revision, visibility },
                },
              })
          }}
        >
          {options.length ? (
            <SelectField label={labels('form')} value={revision} onChange={setRevision} required>
              <option value="">{labels('chooseForm')}</option>
              {options.map((form) => (
                <option key={form.id} value={form.current_revision_id!}>
                  {form.title}
                </option>
              ))}
            </SelectField>
          ) : (
            <p className="muted">{labels('noForm')}</p>
          )}
          <More list={forms} />
          <label className="svc-check">
            <input
              type="radio"
              name="audience"
              checked={visibility === 'INTERNAL'}
              disabled={!item.can_note}
              onChange={() => setVisibility('INTERNAL')}
            />
            {t('forTeam')}
          </label>
          <label className="svc-check">
            <input
              type="radio"
              name="audience"
              checked={visibility === 'SHARED'}
              disabled={!item.can_reply}
              onChange={() => setVisibility('SHARED')}
            />
            {t('forCustomer')}
          </label>
          {save.isError && <Problem reason={save.error} />}
          <Submit busy={save.isPending} disabled={!revision || !allowed}>
            {t('addForm')}
          </Submit>
        </form>
      )}
    </details>
  )
}
function ShareArticle({ item }: Props) {
  const t = useText(serviceText)
  const labels = useText(agentText)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const list = usePages<KnowledgeArticle>(
    '/service/projects/' + item.project_id + '/articles?limit=100',
    open,
  )
  const options = list.items.filter(
    (row) => row.portal_id === item.portal_id && row.published_revision_id && row.state === 'PUBLISHED',
  )
  const save = useCommand(async () => {
    setSelected('')
    await refresh('/service/requests', '/service/queues', '/issues/')
    notify(labels('sent'))
  })
  return (
    <details className="svc-panel" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{labels('addArticle')}</summary>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : (
        <form
          className="svc-stack svc-form"
          onSubmit={(event) => {
            event.preventDefault()
            if (selected && !save.isPending)
              save.mutate({
                path: '/service/requests/' + item.id + '/articles',
                options: { method: 'POST', body: { article_id: selected } },
              })
          }}
        >
          {options.length ? (
            <SelectField
              label={t('article')}
              hint={labels('articleHint')}
              value={selected}
              onChange={setSelected}
              required
            >
              <option value="">{labels('chooseArticle')}</option>
              {options.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.title}
                </option>
              ))}
            </SelectField>
          ) : (
            <p className="muted">{labels('noArticle')}</p>
          )}
          <More list={list} />
          {save.isError && <Problem reason={save.error} />}
          <Submit busy={save.isPending} disabled={!selected}>
            {t('post')}
          </Submit>
        </form>
      )}
    </details>
  )
}
export function AgentTools({ item, canEdit }: Props & { canEdit: boolean }) {
  return (
    <>
      {canEdit && <Access key={item.version} item={item} />}
      {(item.can_note || item.can_reply) && (
        <FeatureGate module="FORMS">
          <AttachForm item={item} />
        </FeatureGate>
      )}
      <AttachedForms route={'/service/requests/' + item.id} forms={item.forms} />
      {item.can_reply && <ShareArticle item={item} />}
    </>
  )
}
