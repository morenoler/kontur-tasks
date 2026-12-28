import { Plus } from 'lucide-react'
import { useState } from 'react'
import type { CustomerProfile, ServicePortal } from '../../../packages/contracts/src/service.js'
import type { Member } from '../../../packages/contracts/src/types.js'
import { common, useText } from './locale'
import { profileChanges, type ProfileField } from './brand-model'
import { brandText } from './brand-text'
import { customerText } from './customers-text'
import { serviceText } from './service-text'
import { teamText } from './team-text'
import { useCommand, useDebounced, useInvalidate, usePages, useSite } from './work-context'
import { CheckField, SelectField, toggled, useServiceQuery } from './service-common'
import { Blank, Dialog, Cancel, More, SearchBox, Submit, Problem } from './ui'
import { Loading } from './frame'

type Props = { portal: ServicePortal; manage: boolean }
function AddCustomer({
  portal,
  excluded,
  close,
}: {
  portal: ServicePortal
  excluded: Set<string>
  close: () => void
}) {
  const t = useText(customerText)
  const team = useText(teamText)
  const shared = useText(serviceText)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const refresh = useInvalidate()
  const { notify } = useSite()
  const term = useDebounced(query.trim())
  const members = usePages<Member>('/members?limit=100' + (term ? '&q=' + encodeURIComponent(term) : ''))
  const options = members.items.filter(
    (m) => m.role !== 'guest' && m.state === 'ACTIVE' && !excluded.has(m.user_id),
  )
  const save = useCommand(async () => {
    await refresh('/service/portals/' + portal.id + '/profiles')
    close()
    notify(t('added'))
  })
  return (
    <Dialog title={t('add')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (selected && !save.isPending)
            save.mutate({
              path: '/service/portals/' + portal.id + '/profiles',
              options: { method: 'POST', body: { user_id: selected } },
            })
        }}
      >
        <p>{t('userHint')}</p>
        <SearchBox
          label={t('search')}
          clear={shared('clear')}
          value={query}
          onChange={(value) => {
            setQuery(value.slice(0, 120))
            setSelected('')
          }}
        />
        {members.isError ? (
          <Problem reason={members.error} retry={() => void members.refetch()} />
        ) : members.isPending ? (
          <Loading />
        ) : (
          <>
            <SelectField label={t('user')} value={selected} required onChange={setSelected}>
              <option value="">{t('choose')}</option>
              {options.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.name} · {m.email} · {team(m.role)}
                </option>
              ))}
            </SelectField>
            <More list={members} />
          </>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!selected || !options.some((m) => m.user_id === selected)}>
            {shared('add')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function ProfileEditor({
  profile,
  portal,
  manage,
  close,
}: { profile: CustomerProfile; close: () => void } & Props) {
  const t = useText(customerText)
  const base = useText(common)
  const refresh = useInvalidate()
  const { notify } = useSite()
  const [active, setActive] = useState(profile.active)
  const [products, setProducts] = useState(profile.products?.join('\n') ?? '')
  const [terms, setTerms] = useState(profile.terms ?? '')
  const [notes, setNotes] = useState(profile.notes ?? '')
  const [selected, setSelected] = useState(profile.organizations?.map((o) => o.id) ?? [])
  const writable = (key: CustomerProfile['writable'][number]) => profile.writable.includes(key)
  const [replace, setReplace] = useState<ProfileField[]>([])
  const brand = useText(brandText)
  const hidden = (key: Exclude<ProfileField, 'requests'>) => writable(key) && profile[key] === undefined
  const confirm = (key: Exclude<ProfileField, 'requests'>) =>
    hidden(key) && (
      <div className="svc-stack">
        <CheckField
          label={brand('replace') + ' · ' + t(key)}
          checked={replace.includes(key)}
          onChange={() => setReplace(toggled(replace, key))}
        />
        {replace.includes(key) && <p className="field-hint">{brand('hiddenHint')}</p>}
      </div>
    )
  const orgs = useServiceQuery<{ data: { id: string; name: string }[] }>(
    '/service/brands/' + portal.brand_id + '/organization-options',
    writable('organizations') && (!hidden('organizations') || replace.includes('organizations')),
  )
  const data = profileChanges(
    profile,
    { active, products, terms, notes, organizations: selected },
    replace,
    manage,
  )
  const changed = Object.keys(data).length > 0
  const save = useCommand(async () => {
    await refresh('/service/portals/', '/service/profiles/', '/service/requests')
    close()
    notify(t('saved'))
  })
  return (
    <Dialog title={t('profile')} onClose={close} busy={save.isPending} size="wide">
      <form
        className="dialog-form svc-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (changed && !save.isPending)
            save.mutate({
              path: '/service/profiles/' + profile.id,
              options: { method: 'PATCH', version: profile.version, body: data },
            })
        }}
      >
        <div>
          <h3>{profile.name}</h3>
          <span className="muted">{profile.email}</span>
        </div>
        {manage ? (
          <CheckField label={t('enabled')} checked={active} onChange={setActive} />
        ) : (
          <p>{t(active ? 'enabled' : 'disabled')}</p>
        )}
        {confirm('organizations')}
        {(profile.organizations || replace.includes('organizations')) && (
          <fieldset className="svc-group">
            <legend>{t('organizations')}</legend>
            {!writable('organizations') ? (
              <p>{profile.organizations?.map((o) => o.name).join(', ') || '—'}</p>
            ) : orgs.isError ? (
              <Problem reason={orgs.error} retry={() => void orgs.refetch()} />
            ) : orgs.isPending ? (
              <Loading />
            ) : orgs.data.data.length ? (
              <div className="svc-checks">
                {orgs.data.data.map((org) => (
                  <CheckField
                    key={org.id}
                    label={org.name}
                    checked={selected.includes(org.id)}
                    onChange={() => setSelected(toggled(selected, org.id))}
                  />
                ))}
              </div>
            ) : (
              <p className="muted">{t('noOrgs')}</p>
            )}
          </fieldset>
        )}
        {confirm('products')}
        {(profile.products !== undefined || replace.includes('products')) && (
          <label className="field">
            {t('products')}
            <textarea
              className="control"
              disabled={!writable('products')}
              rows={3}
              value={products}
              onChange={(event) => setProducts(event.target.value)}
            />
            <span className="field-hint">{t('productsHint')}</span>
          </label>
        )}
        {confirm('terms')}
        {(profile.terms !== undefined || replace.includes('terms')) && (
          <label className="field">
            {t('terms')}
            <textarea
              className="control"
              disabled={!writable('terms')}
              value={terms}
              maxLength={4000}
              rows={3}
              onChange={(event) => setTerms(event.target.value)}
            />
          </label>
        )}
        {confirm('notes')}
        {(profile.notes !== undefined || replace.includes('notes')) && (
          <label className="field">
            {t('notes')}
            <textarea
              className="control"
              disabled={!writable('notes')}
              value={notes}
              maxLength={16000}
              rows={4}
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
        )}
        {profile.requests && (
          <section className="svc-stack">
            <h3>{t('requests')}</h3>
            {!profile.requests.length && <p>—</p>}
            {profile.requests.map((row) => (
              <div key={row.id} className="svc-row svc-between">
                <strong>
                  {row.key} · {row.summary}
                </strong>
                <span>{row.status}</span>
              </div>
            ))}
          </section>
        )}
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          {(manage || profile.writable.length > 0) && (
            <Submit busy={save.isPending} disabled={!changed}>
              {base('save')}
            </Submit>
          )}
        </footer>
      </form>
    </Dialog>
  )
}
export function CustomerDetails({ portal, manage, id, close }: { id: string; close: () => void } & Props) {
  const query = useServiceQuery<CustomerProfile>('/service/profiles/' + id)
  if (query.isSuccess)
    return <ProfileEditor profile={query.data} portal={portal} manage={manage} close={close} />
  return (
    <Dialog title={portal.name} onClose={close}>
      {query.isPending ? <Loading /> : <Problem reason={query.error} retry={() => void query.refetch()} />}
    </Dialog>
  )
}
export function CustomerProfiles({ portal, manage }: Props) {
  const t = useText(customerText)
  const shared = useText(serviceText)
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState<CustomerProfile | 'add'>()
  const term = useDebounced(query.trim())
  const list = usePages<CustomerProfile>(
    '/service/portals/' + portal.id + '/profiles?limit=100' + (term ? '&q=' + encodeURIComponent(term) : ''),
  )
  const close = () => setEdit(undefined)
  return (
    <section className="svc-stack">
      <div className="svc-line svc-toolbar">
        <SearchBox
          label={t('search')}
          clear={shared('clear')}
          value={query}
          onChange={(v) => setQuery(v.slice(0, 150))}
        />
        {manage && (
          <button type="button" className="button" onClick={() => setEdit('add')}>
            <Plus aria-hidden size={16} />
            {t('add')}
          </button>
        )}
      </div>
      {list.isError ? (
        <Problem reason={list.error} retry={() => void list.refetch()} />
      ) : list.isPending ? (
        <Loading />
      ) : !list.items.length ? (
        <Blank title={t('empty')} />
      ) : (
        <>
          <div className="svc-grid">
            {list.items.map((profile) => (
              <article key={profile.id} className="svc-panel svc-stack">
                <header className="svc-between">
                  <h3>{profile.name}</h3>
                  <span className={'badge ' + (profile.active ? 'positive' : 'amber')}>
                    {t(profile.active ? 'enabled' : 'disabled')}
                  </span>
                </header>
                <p>{profile.email}</p>

                <button className="button" type="button" onClick={() => setEdit(profile)}>
                  {t('open')}
                </button>
              </article>
            ))}
          </div>
          <More list={list} />
        </>
      )}
      {edit === 'add' && manage ? (
        <AddCustomer
          portal={portal}
          excluded={new Set(list.items.map((profile) => profile.user_id))}
          close={close}
        />
      ) : (
        edit &&
        edit !== 'add' && <CustomerDetails portal={portal} manage={manage} id={edit.id} close={close} />
      )}
    </section>
  )
}
