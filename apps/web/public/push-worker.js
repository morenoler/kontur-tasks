/* global self, URL */
'use strict'
function localPath(value) {
  if (typeof value !== 'string' || !/^\/t\/[\w-]+\//.test(value) || value.includes('\\')) return
  try {
    const url = new URL(value, self.location.origin)
    if (url.origin === self.location.origin && /^\/t\/[\w-]+\//.test(url.pathname)) {
      return url.pathname + url.search + url.hash
    }
  } catch {
    return
  }
}

self.addEventListener('push', (event) => {
  let payload
  try {
    payload = event.data?.json()
  } catch {
    return
  }
  const path = localPath(payload?.url)
  if (!path || typeof payload.title !== 'string' || typeof payload.body !== 'string') return
  event.waitUntil(self.registration.showNotification(payload.title, {
    body: payload.body,
    tag: typeof payload.tag === 'string' ? payload.tag : undefined,
    data: path,
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = localPath(event.notification.data)
  if (path) event.waitUntil(self.clients.openWindow(path))
})
