/* global window, document */
'use strict'
window.addEventListener('message', (event) => {
  if (event.source !== window.parent || event.origin !== window.location.origin) return
  const payload = event.data
  if (payload?.version !== 1 || !Number.isSafeInteger(payload.blockers) || payload.blockers < 0) return
  document.getElementById('count').textContent = String(payload.blockers)
})
