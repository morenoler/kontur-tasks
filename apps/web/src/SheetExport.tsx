import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, FileSpreadsheet, RefreshCw, SearchCheck } from 'lucide-react'
import type { Connection } from '../../../packages/contracts/src/integrations.js'
import type { SheetTarget, SheetPreview, SheetDelivery } from '../../../packages/contracts/src/sheets.js'
import { spreadsheetId, spreadsheetCell } from './exchange'
import { exchangeText } from './exchange-text'
import { useLocale, useText } from './locale'
import { useOperation } from './features'
import { canManageTeam } from './organization'
import { formatDate } from './projects'
import { Cancel, Dialog, Problem, Submit, requireConfirmation } from './ui'
import { useCommand, usePages, useSite } from './work-context'
import './styles/exchange.css'

export function useSheetAccounts(active: boolean) {
  const {
    tenant,
    session: { user },
  } = useSite()
  const enabled = useOperation('sheets.preview') && active && canManageTeam(tenant.role)
  const { items, isError, fetchNextPage, hasNextPage, isFetching } = usePages<Connection>(
    '/connections?limit=100',
    enabled,
  )
  useEffect(() => {
    if (enabled && !isError && hasNextPage && !isFetching) void fetchNextPage()
  }, [enabled, isError, hasNextPage, isFetching, fetchNextPage])
  return enabled && !isError
    ? items.filter(
        (c) =>
          c.owner_id === user.id &&
          c.state === 'ACTIVE' &&
          c.provider === 'SHEETS' &&
          c.scopes.includes('write'),
      )
    : []
}
type Account = ReturnType<typeof useSheetAccounts>[number]

function SheetReview({
  preview,
  back,
  close,
  complete,
}: {
  preview: SheetPreview
  back: () => void
  close: () => void
  complete: (result: SheetDelivery) => void
}) {
  const t = useText(exchangeText)
  const { locale } = useLocale()
  const {
    session: { user },
  } = useSite()
  const [confirm, accept] = useState(false)
  const [expired, expire] = useState(false)
  const send = useCommand<SheetDelivery>(complete)
  useEffect(() => {
    const timer = window.setTimeout(
      () => expire(true),
      Math.max(0, Date.parse(preview.expires_at) - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [preview.expires_at])
  const [header, ...sample] = preview.sample
  return (
    <Dialog size="wide" title="Google Sheets" busy={send.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onSubmit={(e) => {
          e.preventDefault()
          if (!confirm || expired || send.isPending) return
          send.mutate({
            path: '/sheet-previews/' + preview.id + '/confirm',
            options: { method: 'POST', version: preview.version, body: { confirm: true } },
          })
        }}
      >
        <dl className="sheet-target">
          <dt>{t('recipient')}</dt>
          <dd>{preview.account}</dd>
          <dt>{t('spreadsheet')}</dt>
          <dd>{preview.spreadsheet_id}</dd>
          <dt>{t('range')}</dt>
          <dd>
            <strong>{preview.range}</strong>
          </dd>
          <dt>{t('rows')}</dt>
          <dd>{preview.row_count}</dd>
          <dt>{t('columns')}</dt>
          <dd>{preview.column_count}</dd>
        </dl>
        <div className="sheet-sample" tabIndex={0} role="region" aria-label={t('sample')}>
          <table>
            <caption>{t('sample')}</caption>
            <thead>
              <tr>
                {header?.map((cell, i) => (
                  <th key={i} scope="col">
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sample.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="note warning">{t('warning')}</div>
        {expired ? (
          <p role="alert" className="field-error">
            {t('expired')}
          </p>
        ) : (
          <p className="small muted">
            {t('expires')} {formatDate(preview.expires_at, locale, user.timezone, true)}
          </p>
        )}
        <label className="csv-confirm">
          <input
            type="checkbox"
            checked={confirm}
            disabled={send.isPending || expired}
            onChange={(e) => accept(e.target.checked)}
          />
          {t('accept')}
        </label>
        {send.isError && <Problem reason={send.error} />}
        <div className="dialog-actions">
          <button className="button" type="button" disabled={send.isPending} onClick={back}>
            {t('back')}
          </button>
          <Submit icon={FileSpreadsheet} busy={send.isPending} disabled={!confirm || expired}>
            {t('send')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

function TransferState({
  result,
  preview,
  close,
}: {
  result: SheetDelivery
  preview: SheetPreview
  close: () => void
}) {
  const t = useText(exchangeText)
  const { key, api } = useSite()
  const status = '/sheet-previews/' + result.id
  const check = useQuery({
    queryKey: [...key, status],
    queryFn: ({ signal }) => api.request<SheetDelivery>(status, { signal }),
    initialData: result,
    staleTime: 0,
  })
  return (
    <Dialog title="Google Sheets" onClose={close}>
      <div className="dialog-form">
        {check.isError ? (
          <Problem reason={check.error} retry={() => void check.refetch()} />
        ) : (
          <>
            <p className="sheet-range">
              {preview.account} · <strong>{preview.range}</strong>
            </p>
            <strong role="status">{t(check.data.state)}</strong>
            <a
              href={
                'https://docs.google.com/spreadsheets/d/' +
                encodeURIComponent(preview.spreadsheet_id) +
                '/edit'
              }
              rel="noreferrer"
              target="_blank"
            >
              {t('openSheet')} <ArrowUpRight size={14} aria-hidden />
            </a>
          </>
        )}
        <div className="dialog-actions">
          <button
            className="button"
            type="button"
            disabled={check.isFetching}
            onClick={() => void check.refetch()}
          >
            <RefreshCw size={16} aria-hidden className={check.isFetching ? 'spin' : ''} />
            {t('refresh')}
          </button>
          <button className="button primary" type="button" onClick={close}>
            {t('close')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
function SheetForm({ id, accounts, close }: { id: string; accounts: Account[]; close: () => void }) {
  const t = useText(exchangeText)
  const [account, setAccount] = useState(accounts[0]?.id ?? '')
  const [document, setDocument] = useState('')
  const [sheet, setSheet] = useState('')
  const [cell, setCell] = useState('A1')
  const [preview, setPreview] = useState<SheetPreview>()
  const [result, setResult] = useState<SheetDelivery>()
  const check = useCommand<SheetPreview>(setPreview)
  const target: SheetTarget = {
    connection_id: account,
    spreadsheet_id: spreadsheetId(document),
    sheet: sheet.trim(),
    start_cell: spreadsheetCell(cell),
  }
  const invalidSheet = !target.sheet || /[!:\\/?*[\]\p{Cc}]/u.test(sheet)
  const ready =
    !!target.spreadsheet_id && !!target.start_cell && !invalidSheet && accounts.some((c) => c.id === account)
  if (preview && result) return <TransferState result={result} preview={preview} close={close} />
  if (preview)
    return (
      <SheetReview
        preview={preview}
        back={() => {
          setPreview(undefined)
          check.reset()
        }}
        close={close}
        complete={setResult}
      />
    )
  return (
    <Dialog title="Google Sheets" busy={check.isPending} onClose={close}>
      <form
        className="dialog-form"
        onKeyDown={requireConfirmation}
        onChange={() => check.reset()}
        onSubmit={(e) => {
          e.preventDefault()
          if (!ready || check.isPending) return
          check.mutate({
            path: '/exports/' + id + '/sheets/preview',
            options: { method: 'POST', body: target },
          })
        }}
      >
        <label className="field">
          {t('connection')}
          <select
            className="control"
            required
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            disabled={check.isPending}
          >
            {accounts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {c.external_account}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          {t('spreadsheet')}
          <input
            data-focus
            className="control"
            value={document}
            onChange={(e) => setDocument(e.target.value)}
            required
            disabled={check.isPending}
            autoComplete="off"
            maxLength={2048}
            aria-describedby="sheet-hint"
            aria-invalid={!!document && !target.spreadsheet_id}
          />
        </label>
        <span id="sheet-hint" className="muted small">
          {t('spreadsheetHint')}
        </span>
        <div className="sheet-fields">
          <label className="field">
            {t('sheet')}
            <input
              className="control"
              value={sheet}
              onChange={(e) => setSheet(e.target.value)}
              maxLength={100}
              required
              disabled={check.isPending}
              aria-invalid={!!sheet && invalidSheet}
            />
          </label>
          <label className="field">
            {t('cell')}
            <input
              className="control"
              value={cell}
              onChange={(e) => setCell(e.target.value.toUpperCase())}
              maxLength={10}
              placeholder={t('cellHint')}
              required
              disabled={check.isPending}
              aria-invalid={!!cell && !target.start_cell}
            />
          </label>
        </div>
        {!!sheet && invalidSheet && (
          <span className="field-error" role="alert">
            {t('sheetError')}
          </span>
        )}
        {!!cell && !target.start_cell && (
          <span className="field-error" role="alert">
            {t('cellError')}
          </span>
        )}
        {check.isError && <Problem reason={check.error} />}
        <div className="dialog-actions">
          <Cancel onClick={close} disabled={check.isPending} />
          <Submit busy={check.isPending} disabled={!ready} icon={SearchCheck}>
            {t('check')}
          </Submit>
        </div>
      </form>
    </Dialog>
  )
}

export function SheetExport({ id, accounts }: { id: string; accounts: Account[] }) {
  const [open, show] = useState(false)
  return (
    <>
      <button className="button compact" type="button" onClick={() => show(true)}>
        <FileSpreadsheet size={16} aria-hidden />
        Google Sheets
      </button>
      {open && <SheetForm id={id} accounts={accounts} close={() => show(false)} />}
    </>
  )
}
