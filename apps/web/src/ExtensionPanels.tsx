import { useEffect, useRef } from 'react'
import type { ExtensionPanel } from '../../../packages/contracts/src/integrations.js'
import { integrationText } from './integration-text'
import { useText } from './locale'
import { usePages } from './work-context'
import { Problem } from './ui'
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
export function ExtensionPanels({ issueId }: { issueId: string }) {
  const list = usePages<ExtensionPanel>('/issues/' + issueId + '/extensions')
  if (list.isError) return <Problem reason={list.error} retry={() => void list.refetch()} />
  return list.items
    .filter((item) => item.manifest_id === 'demo.blockers')
    .map((item) => <Blockers panel={item} key={item.id} />)
}
