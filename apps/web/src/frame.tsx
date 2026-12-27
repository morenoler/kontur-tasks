import { Component, type ReactNode } from 'react'
import { AlertCircle, Globe2, LoaderCircle, RotateCw, WifiOff } from 'lucide-react'
import { common, useLocale, useText } from './locale'

export function Logo() {
  const t = useText(common)
  return (
    <span className="brand">
      <img src="/mark.svg" width={34} height={34} alt="" />
      <span>{t('brand')}</span>
    </span>
  )
}

export function LanguageSwitch() {
  const { locale, setLocale } = useLocale()
  const t = useText(common)
  return (
    <button className="button plain compact" type="button" aria-label={(locale === 'ru' ? 'EN' : 'RU') + ' · ' + t('lang')}
      title={t('lang')} onClick={() => setLocale(locale === 'ru' ? 'en' : 'ru')}>
      <Globe2 size={16} aria-hidden />{locale === 'ru' ? 'EN' : 'RU'}
    </button>
  )
}

export function Loading({ label }: { label?: string }) {
  const t = useText(common)
  return (
    <span className="loading" role="status">
      <LoaderCircle aria-hidden size={18} className="spin" />{label ?? t('loading')}
    </span>
  )
}

export function AppStatus({ retry, fatal }: { retry?: () => void; fatal?: boolean }) {
  const t = useText(common)
  return (
    <main className="app-status">
      <Logo />
      {retry ?
        <section className="status-body" role="alert">
          {fatal ? <AlertCircle aria-hidden size={32} /> : <WifiOff aria-hidden size={32} />}
          <h1>{t(fatal ? 'appError' : 'unavailable')}</h1>
          {!fatal && <p>{t('unavailableDetail')}</p>}
          <button type="button" className="button" onClick={retry}>
            <RotateCw aria-hidden size={16} />{t(fatal ? 'refresh' : 'reload')}
          </button>
        </section> : <Loading label={t('loadingApp')} />}
    </main>
  )
}

export class RootErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override render() {
    return this.state.failed
      ? <AppStatus retry={() => window.location.reload()} fatal />
      : this.props.children
  }
}
