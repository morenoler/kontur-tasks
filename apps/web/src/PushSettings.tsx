import { useMutation, useQuery } from '@tanstack/react-query'
import { Bell, BellOff } from 'lucide-react'
import { useState } from 'react'
import type { BrowserSubscription } from '../../../packages/contracts/src/channels.js'
import { Loading } from './frame'
import { useLocale, useText } from './locale'
import { canManageTeam } from './organization'
import { formatDate } from './projects'
import { Cancel, Dialog, Problem, Submit } from './ui'
import { useInvalidate, useSite } from './work-context'

const copy = {
  title: ['Уведомления в браузере', 'Browser notifications'],
  unavailable: ['Web Push не настроен.', 'Web Push is not configured.'],
  setup: [
    'Настройте ключи Web Push на сервере и откройте приложение по HTTPS.',
    'Configure the Web Push keys on the server and open the app over HTTPS.',
  ],
  unsupported: [
    'Для Web Push нужен совместимый браузер и защищённое соединение.',
    'Web Push requires a compatible browser and a secure connection.',
  ],
  enable: ['Включить на этом устройстве', 'Enable on this device'],
  replace: ['Перенести на это устройство', 'Switch to this device'],
  disable: ['Отключить Web Push', 'Turn off Web Push'],
  consent: [
    'Браузер запросит разрешение на уведомления. На экране блокировки не появятся названия и описания задач.',
    'Your browser will ask for notification access. Issue titles and descriptions stay off the lock screen.',
  ],
  one: [
    'В организации может быть только одна подписка. Предыдущее устройство перестанет получать уведомления.',
    'Only one device can be subscribed in this organization. The previous subscription will be replaced.',
  ],
  stop: [
    'Уведомления этой организации перестанут приходить на подписанное устройство. Внутренняя лента сохранится.',
    'Notifications for this organization will stop on the subscribed device. Your in-app feed will remain available.',
  ],
  active: ['Подписка действует с', 'Subscribed since'],
  enabled: ['Уведомления браузера включены', 'Browser notifications enabled'],
  disabled: ['Уведомления браузера отключены', 'Browser notifications disabled'],
  failed: [
    'Не удалось оформить подписку. Проверьте разрешения браузера и повторите попытку.',
    'Subscription failed. Check your browser permissions and try again.',
  ],
} as const
const path = '/push-subscription'
type Response = {
  public_key: string | null
  subscription: { id: string; version: number; created_at: string } | null
}
const supported = () =>
  window.isSecureContext &&
  'serviceWorker' in navigator &&
  'PushManager' in window &&
  'Notification' in window

async function localRegistration(scope: string) {
  const registration = await navigator.serviceWorker.getRegistration(scope)
  return registration?.scope === new URL(scope, location.origin).href ? registration : undefined
}
async function activate(registration: ServiceWorkerRegistration) {
  if (registration.active?.state === 'activated') return
  const worker = registration.installing ?? registration.waiting ?? registration.active
  if (!worker) throw new Error('registration')
  await new Promise<void>((resolve, reject) => {
    const stop = window.setTimeout(() => finish(false), 15000)
    function finish(ok: boolean) {
      window.clearTimeout(stop)
      worker!.removeEventListener('statechange', changed)
      if (ok) resolve()
      else reject(new Error('activation'))
    }
    function changed() {
      if (worker!.state === 'activated') finish(true)
      if (worker!.state === 'redundant') finish(false)
    }
    worker.addEventListener('statechange', changed)
    changed()
  })
}
async function browserSubscribe(scope: string, publicKey: string): Promise<BrowserSubscription> {
  if (!supported() || (await Notification.requestPermission()) !== 'granted') throw new Error('permission')
  const registration = await navigator.serviceWorker.register('/push-worker.js', { scope })
  await activate(registration)
  const key = publicKey.replace(/-/g, '+').replace(/_/g, '/')
  const applicationServerKey = Uint8Array.from(atob(key + '='.repeat((4 - (key.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  )
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey,
  })
  const keys = subscription.toJSON().keys
  if (!keys?.p256dh || !keys.auth) throw new Error('keys')
  return { endpoint: subscription.endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } }
}
async function browserUnsubscribe(scope: string) {
  if (!supported()) return
  const registration = await localRegistration(scope)
  const subscription = await registration?.pushManager.getSubscription()
  if (subscription) await subscription.unsubscribe()
  await registration?.unregister()
}

function Consent({ data, disable, close }: { data: Response; disable: boolean; close: () => void }) {
  const {
    tenant,
    session: { user },
    api,
    notify,
  } = useSite()
  const t = useText(copy)
  const invalidate = useInvalidate()
  const title = t(disable ? 'disable' : data.subscription ? 'replace' : 'enable')
  // Separate registrations let switching users or tenants keep their own opt-ins.
  const scope = '/_push/' + encodeURIComponent(tenant.id) + '/' + encodeURIComponent(user.id) + '/'
  const save = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      if (disable && data.subscription) {
        await api.request(path + '/' + data.subscription.id, {
          method: 'DELETE',
          version: data.subscription.version,
        })
        await browserUnsubscribe(scope).catch(() => undefined)
      } else if (!disable && data.public_key) {
        const body = await browserSubscribe(scope, data.public_key)
        await api.request(path, { method: 'POST', body })
      } else throw new Error('state')
    },
    onSuccess: async () => {
      await invalidate(path)
      notify(t(disable ? 'disabled' : 'enabled'))
      close()
    },
    onError: () => void invalidate(path),
  })
  return (
    <Dialog size="small" title={title} busy={save.isPending} onClose={close}>
      <form
        className="dialog-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <strong>{tenant.name}</strong>
        <p>{t(disable ? 'stop' : 'consent')}</p>
        {!disable && data.subscription && <p className="note warning">{t('one')}</p>}
        {save.isError && <Problem reason={save.error}>{disable ? undefined : t('failed')}</Problem>}
        <footer className="dialog-actions">
          <Cancel onClick={close} disabled={save.isPending} />
          <Submit busy={save.isPending} icon={disable ? BellOff : Bell} danger={disable}>
            {title}
          </Submit>
        </footer>
      </form>
    </Dialog>
  )
}
export function PushSettings() {
  const {
    tenant,
    key,
    api,
    session: { user },
  } = useSite()
  const t = useText(copy),
    { locale } = useLocale()
  const [dialog, open] = useState<{ data: Response; disable: boolean }>()
  const query = useQuery({
    queryKey: [...key, path],
    queryFn: ({ signal }) => api.request<Response>(path, { signal }),
    retry: false,
  })
  const data = query.data
  return (
    <section className="bordered form-stack">
      <h2>{t('title')}</h2>
      {query.isError ? (
        <Problem reason={query.error} retry={() => void query.refetch()} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          {!data.public_key ? (
            <p className="muted small">
              {t('unavailable')} {canManageTeam(tenant.role) && t('setup')}
            </p>
          ) : (
            !supported() && <p className="small">{t('unsupported')}</p>
          )}
          {data.subscription && (
            <p className="small">
              {t('active')} {formatDate(data.subscription.created_at, locale, user.timezone, true)}
            </p>
          )}
          <div className="page-toolbar">
            {data.public_key && supported() && (
              <button type="button" className="button" onClick={() => open({ data, disable: false })}>
                <Bell size={16} aria-hidden />
                {t(data.subscription ? 'replace' : 'enable')}
              </button>
            )}
            {data.subscription && (
              <button type="button" className="button" onClick={() => open({ data, disable: true })}>
                <BellOff size={16} aria-hidden />
                {t('disable')}
              </button>
            )}
          </div>
        </>
      )}
      {dialog && <Consent {...dialog} close={() => open(undefined)} />}
    </section>
  )
}
