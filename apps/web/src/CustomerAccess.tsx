import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import type { CustomerOrg, CustomerProfile, ServicePortal } from '../../../packages/contracts/src/service.js'
import { common, useText } from './locale'
import { customerText } from './customers-text'
import { useCommand, usePages, useInvalidate, useSite } from './work-context'
import { CheckField, InputField, toggled, useServiceQuery } from './service-common'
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
