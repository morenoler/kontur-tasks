import { RefreshCw } from 'lucide-react'
import type { Connection, ConnectionCapabilities } from '../../../packages/contracts/src/integrations.js'
import { failure } from './identity'
import { integrationText } from './integration-text'
import { useText } from './locale'
import { usePages } from './work-context'

export function useConnections(enabled = true) {
  const list = usePages<Connection, { capabilities?: ConnectionCapabilities }>(
    '/connections?limit=100',
    enabled,
  )
  const status = failure(list.error).status
  // A transient refetch failure must not unmount an open editor. Retain just
  // its local input, not the right to submit or cached receiver choices.
  const keepDraft = list.isRefetchError && (!status || status === 408 || status === 429 || status >= 500)
  const pages = list.isSuccess ? list.data.pages : []
  const settings = pages[0]?.capabilities
  const canConnect = !!settings?.secret_storage
  const canSend = canConnect && !!settings?.webhook_destinations
  const allowed = new Set(
    canSend ? pages.flatMap((page) => page.capabilities?.webhook_connection_ids ?? []) : [],
  )
  const receivers = list.items.filter(
    (row) => row.state === 'ACTIVE' && !!row.endpoint && row.scopes.includes('send') && allowed.has(row.id),
  )
  return { ...list, canConnect, canSend, receivers, keepDraft }
}

export function ConnectionSetup({ list }: { list: ReturnType<typeof useConnections> }) {
  const t = useText(integrationText)
  if (!list.isSuccess || list.canSend) return null
  return (
    <aside className="connection-setup" aria-label={t('setup')}>
      <div>
        <h3>{t(list.canConnect ? 'noTargets' : 'noVault')}</h3>
        <p>{t(list.canConnect ? 'targetsHint' : 'vaultHint')}</p>
      </div>
      <button
        type="button"
        className="button compact"
        aria-disabled={list.isFetching}
        onClick={() => {
          if (!list.isFetching) void list.refetch()
        }}
      >
        <RefreshCw size={15} aria-hidden className={list.isFetching ? 'spin' : ''} />
        {t('recheck')}
      </button>
    </aside>
  )
}
