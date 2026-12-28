import { useEffect, useRef, useState } from 'react'
import { ListChecks } from 'lucide-react'
import { IssueLink } from './issue-context'
import type { IssueRef } from '../../../packages/contracts/src/types.js'
import { Loading } from './frame'
import type { ExtensionPanel } from '../../../packages/contracts/src/integrations.js'
import { integrationText } from './integration-text'
import { useText } from './locale'
import { usePages } from './work-context'
import { Problem, More } from './ui'
import './styles/integrations.css'

function Blockers({ panel }: { panel: ExtensionPanel }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const t = useText(integrationText)
  const count = panel.blockers
  // The sandbox is an opaque origin. Address only this frame, never send issue or session data.
  function deliver() {
    frame.current?.contentWindow?.postMessage({ version: 1, blockers: count }, '*')
  }
  useEffect(deliver, [count])
  return (
    <section className="integration-issue">
      <h3>{t('blockers')}</h3>
      <iframe
        title={t('blockers')}
        ref={frame}
        src="/blockers.html"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        onLoad={deliver}
      />
    </section>
  )
}
function BlockerCommand({ issueId, entry }: { issueId: string; entry: ExtensionPanel }) {
  const t = useText(integrationText)
  const [open, show] = useState(false)
  const list = usePages<IssueRef>('/issues/' + issueId + '/extensions/' + entry.id + '/blockers', open)
  return (
    <section className="integration-detail">
      <button type="button" className="button plain compact" aria-expanded={open} onClick={() => show(!open)}>
        <ListChecks size={16} aria-hidden />
        {t(open ? 'reportHide' : 'reportCommand')} · {entry.blockers}
      </button>
      {open && (
        <div className="integration-list">
          {list.isPending ? (
            <Loading />
          ) : list.isError ? (
            <Problem reason={list.error} retry={() => void list.refetch()} />
          ) : !list.items.length ? (
            <p className="muted small">{t('noBlockers')}</p>
          ) : (
            list.items.map((row) => (
              <IssueLink key={row.id} issueKey={row.key}>
                {row.key} · {row.summary}
              </IssueLink>
            ))
          )}
          <More list={list} />
        </div>
      )}
    </section>
  )
}

export function ExtensionPanels({ issueId }: { issueId: string }) {
  const list = usePages<ExtensionPanel>('/issues/' + issueId + '/extensions')
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  return list.items.map((item) =>
    item.manifest_id === 'demo.blockers' ? (
      <Blockers panel={item} key={item.id} />
    ) : (
      <BlockerCommand issueId={issueId} entry={item} key={item.id} />
    ),
  )
}
