import { useState } from 'react'
import type {
  Asset,
  AssetRequest,
  AssetLoanInput,
  AssetReturnInput,
} from '../../../packages/contracts/src/assets.js'
import { assetDispositions } from '../../../packages/contracts/src/asset-options.js'
import { assetText } from './asset-text'
import { useText } from './locale'
import { useCommand, useDebounced, useInvalidate, usePages } from './work-context'
import { InputField, SelectField, useServiceTime } from './service-common'
import { Cancel, Dialog, More, Submit, Problem, requireConfirmation } from './ui'
import { Loading } from './frame'
type Props = { asset: Asset; close: () => void }

function ReturnItem({ asset, close }: Props) {
  const t = useText(assetText)
  const time = useServiceTime()
  const refresh = useInvalidate()
  const [state, setState] = useState<AssetReturnInput['disposition']>('AVAILABLE')
  const save = useCommand(async () => {
    await refresh('/assets', '/issues', '/portal/')
    close()
  })
  const loan = asset.active_loan
  if (!loan) return null
  return (
    <Dialog size="small" title={t('return')} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!save.isPending)
            save.mutate({
              path: '/assets/' + asset.id + '/returns',
              options: {
                method: 'POST',
                version: asset.version,
                body: { loan_id: loan.id, disposition: state },
              },
            })
        }}
      >
        <strong>
          {asset.asset_key} · {asset.owner_name ?? t('unavailable')}
        </strong>
        <span>
          {t('issuedAt')} · {time(loan.created_at)}
        </span>
        <SelectField
          label={t('next')}
          value={state}
          required
          onChange={(v) => setState(v as AssetReturnInput['disposition'])}
        >
          {assetDispositions.map((code) => (
            <option key={code} value={code}>
              {t(code)}
            </option>
          ))}
        </SelectField>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending}>{t('giveBack')}</Submit>
        </footer>
      </form>
    </Dialog>
  )
}

function LoanItem({ asset, close }: Props) {
  const t = useText(assetText)
  const refresh = useInvalidate()
  const [text, setText] = useState('')
  const q = useDebounced(text.trim())
  const [recipient, setRecipient] = useState('')
  const [requestId, setRequest] = useState('')
  const route = '/assets/' + asset.id
  const rows = usePages<AssetRequest>(route + '/requests?limit=30' + (q ? '&q=' + encodeURIComponent(q) : ''))
  const selected = rows.isSuccess ? rows.items.find((row) => row.id === requestId) : undefined
  const ready = !!selected?.recipients.some((person) => person.id === recipient) && q === text.trim()
  const save = useCommand(async () => {
    await refresh('/assets', '/issues', '/portal/', '/service/requests')
    close()
  })
  return (
    <Dialog size="regular" title={t('loan')} onClose={close} busy={save.isPending}>
      <form
        className="dialog-form svc-form"
        onKeyDown={requireConfirmation}
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || save.isPending) return
          const body: AssetLoanInput = { request_id: requestId, recipient_id: recipient }
          save.mutate({ path: route + '/loans', options: { method: 'POST', version: asset.version, body } })
        }}
      >
        <strong>
          {asset.asset_key} · {asset.type_name}
        </strong>
        <p className="field-hint">{t('loanNote')}</p>
        <InputField
          type="search"
          label={t('findRequest')}
          focus
          value={text}
          onChange={(next) => {
            setText(next)
            setRequest('')
            setRecipient('')
          }}
          maxLength={160}
        />
        {rows.isError ? (
          <Problem reason={rows.error} retry={() => void rows.refetch()} />
        ) : rows.isPending || q !== text.trim() ? (
          <Loading />
        ) : (
          <>
            {rows.items.length ? (
              <fieldset className="svc-group">
                <legend>{t('requests')}</legend>
                <div className="asset-choices">
                  {rows.items.map((row) => (
                    <label key={row.id} className="svc-check">
                      <input
                        type="radio"
                        name="request"
                        disabled={!row.recipients.length}
                        checked={requestId === row.id}
                        onChange={() => {
                          setRequest(row.id)
                          setRecipient('')
                        }}
                      />
                      <span>
                        {row.key} · {row.summary}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : (
              <p className="field-hint">{t('none')}</p>
            )}
            <More list={rows} />
          </>
        )}
        <SelectField
          label={t('loanTo')}
          value={recipient}
          onChange={setRecipient}
          disabled={!selected}
          required
        >
          <option value="">{t('choice')}</option>
          {selected?.recipients.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </SelectField>
        {save.isError && <Problem reason={save.error} />}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} disabled={!ready}>
            {t('issue')}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}

export default function AssetLoan(props: Props) {
  return props.asset.active_loan ? <ReturnItem {...props} /> : <LoanItem {...props} />
}
