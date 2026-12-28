import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import type {
  CustomerOrg,
  CustomerProfile,
  ProfileGrants,
  ServicePortal,
} from '../../../packages/contracts/src/service.js'
import type { ProjectDetail } from '../../../packages/contracts/src/types.js'
import { common, useText } from './locale'
import { customerText } from './customers-text'
import { serviceText } from './service-text'
import { useCommand, usePages, useInvalidate, useSite } from './work-context'
import { CheckField, InputField, SelectField, toggled, useServiceQuery } from './service-common'
import { Dialog, Cancel, More, Submit, Problem } from './ui'
import { Loading } from './frame'

function OrgEditor({
  portal,
  organization,
  close,
}: {
  portal: ServicePortal
  organization?: CustomerOrg
  close: () => void
}) {
  const t = useText(customerText)
  const base = useText(common)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const profiles = usePages<CustomerProfile>('/service/portals/' + portal.id + '/profiles?limit=100')
  const [name, setName] = useState(organization?.name ?? '')
  const [active, setActive] = useState(organization?.active ?? true)
  const [members, setMembers] = useState(organization?.user_ids ?? [])
  const missing = members.filter((id) => !profiles.items.some((row) => row.user_id === id && row.active))
  const save = useCommand(async () => {
    await refresh('/service/portals', '/service/requests', '/service/profiles')
    close()
    notify(t('orgSaved'))
  })
  return (
    <Dialog title={t(organization ? 'editOrg' : 'newOrg')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim() && !save.isPending)
            save.mutate({
              path: organization
                ? '/service/organizations/' + organization.id
                : '/service/portals/' + portal.id + '/organizations',
              options: {
                method: organization ? 'PUT' : 'POST',
                version: organization?.version,
                body: { name: name.trim(), active, user_ids: members },
              },
            })
        }}
      >
        <InputField label={t('orgName')} value={name} onChange={setName} maxLength={120} required focus />
        <CheckField label={t('orgActive')} checked={active} onChange={setActive} />
        <fieldset className="svc-group">
          <legend>{t('orgPeople')}</legend>
          <p className="field-hint">{t('orgHint')}</p>
          {profiles.isError ? (
            <Problem reason={profiles.error} retry={() => void profiles.refetch()} />
          ) : profiles.isPending ? (
            <Loading />
          ) : (
            <>
              {profiles.items
                .filter((p) => p.active)
                .map((row) => (
                  <CheckField
                    key={row.id}
                    label={row.name + ' · ' + row.email}
                    checked={members.includes(row.user_id)}
                    disabled={!members.includes(row.user_id) && members.length >= 500}
                    onChange={() => setMembers(toggled(members, row.user_id))}
                  />
                ))}
              {!profiles.hasNextPage &&
                missing.map((id) => (
                  <CheckField
                    key={id}
                    label={t('removed')}
                    checked
                    onChange={() => setMembers(toggled(members, id))}
                  />
                ))}
              <More list={profiles} />
            </>
          )}
        </fieldset>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!name.trim() || !profiles.isSuccess}>
            {base(organization ? 'save' : 'create')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function CustomerOrganizations({ portal }: { portal: ServicePortal }) {
  const t = useText(customerText)
  const groups = useServiceQuery<{ data: CustomerOrg[] }>('/service/portals/' + portal.id + '/organizations')
  const [edit, setEdit] = useState<CustomerOrg | 'new'>()
  return (
    <section className="svc-stack">
      <header className="svc-between">
        <h2>{t('organizations')}</h2>
        <button type="button" className="button" onClick={() => setEdit('new')}>
          <Plus size={16} aria-hidden />
          {t('newOrg')}
        </button>
      </header>
      {groups.isError ? (
        <Problem reason={groups.error} retry={() => void groups.refetch()} />
      ) : groups.isPending ? (
        <Loading />
      ) : groups.data.data.length ? (
        <div className="svc-grid">
          {groups.data.data.map((org) => (
            <article key={org.id} className="svc-panel svc-between">
              <div>
                <h3>{org.name}</h3>
                <span className="small muted">
                  {org.active ? t('orgActive') : t('disabled')} · {org.user_ids.length}
                </span>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label={t('editOrg') + ' · ' + org.name}
                title={t('editOrg')}
                onClick={() => setEdit(org)}
              >
                <Pencil size={16} aria-hidden />
              </button>
            </article>
          ))}
        </div>
      ) : (
        <p className="muted">{t('noOrgs')}</p>
      )}
      {edit && (
        <OrgEditor
          portal={portal}
          organization={edit === 'new' ? undefined : edit}
          close={() => setEdit(undefined)}
        />
      )}
    </section>
  )
}

const fields = ['organizations', 'products', 'terms', 'requests', 'notes'] as const
function GrantEditor({ initial, id, path }: { initial?: ProfileGrants; id: string; path: string }) {
  const t = useText(customerText)
  const base = useText(common)
  const { notify } = useSite()
  const refresh = useInvalidate()
  const [grants, setGrants] = useState<ProfileGrants['grants']>(() =>
    fields.map(
      (field) =>
        initial?.grants.find((g) => g.field === field) ?? { field, can_read: false, can_write: false },
    ),
  )
  const save = useCommand(async () => {
    await refresh(path, '/service/profiles', '/service/portals')
    notify(t('grantsSaved'))
  })
  return (
    <form
      className="svc-stack"
      onSubmit={(event) => {
        event.preventDefault()
        if (!save.isPending)
          save.mutate({
            path,
            options: {
              method: 'PUT',
              body: { user_id: id, grants: grants.filter((g) => g.can_read || g.can_write) },
            },
          })
      }}
    >
      <p className="muted">{t('grantsHint')}</p>
      {grants.map((row) => (
        <div key={row.field} className="svc-row svc-between">
          <strong>{t(row.field)}</strong>
          <div className="svc-line">
            <CheckField
              label={t('read')}
              checked={row.can_read}
              onChange={(can_read) =>
                setGrants(
                  grants.map((g) =>
                    g === row ? { ...row, can_read, can_write: row.can_write && can_read } : g,
                  ),
                )
              }
            />
            <CheckField
              label={t('write')}
              checked={row.can_write}
              disabled={row.field === 'requests'}
              onChange={(can_write) =>
                setGrants(
                  grants.map((g) =>
                    g === row ? { ...row, can_write, can_read: row.can_read || can_write } : g,
                  ),
                )
              }
            />
          </div>
        </div>
      ))}
      {save.isError && <Problem reason={save.error} />}
      <Submit busy={save.isPending}>{base('save')}</Submit>
    </form>
  )
}
export function CustomerGrants({ portal, project }: { portal: ServicePortal; project: ProjectDetail }) {
  const t = useText(customerText)
  const shared = useText(serviceText)
  const path = '/service/portals/' + portal.id + '/grants'
  const grants = useServiceQuery<{ data: ProfileGrants[] }>(path)
  const agents = project.members.filter((m) => m.role === 'agent')
  const [selected, setSelected] = useState('')
  const agent = agents.find((a) => a.id === selected) ?? agents[0]
  if (!agent) return <p className="muted">{t('noAgents')}</p>
  return (
    <section className="svc-stack">
      <h2>{shared('access')}</h2>
      <SelectField label={t('agent')} value={agent.id} onChange={setSelected}>
        {agents.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </SelectField>
      {grants.isError ? (
        <Problem reason={grants.error} retry={() => void grants.refetch()} />
      ) : grants.isPending ? (
        <Loading />
      ) : (
        <GrantEditor
          key={agent.id}
          path={path}
          id={agent.id}
          initial={grants.data.data.find((g) => g.user_id === agent.id)}
        />
      )}
    </section>
  )
}
