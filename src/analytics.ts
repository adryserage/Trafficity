import { isDemo } from './state/demo'

/** What a visit sends: the page address (with its `utm_*` parameters), its title and where the visitor came from. */
export interface Visit {
  href: string
  title: string
  referrer: string
}

/** Browser signals asking not to be tracked: Global Privacy Control, or the older Do Not Track. */
const optedOut = () => {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean }
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1'
}

/**
 * Counts one visit of the web demo with OpenPanel: a `screen_view` event, without cookie or stored identifier.
 * Sends nothing outside the demo, without both build variables (set in Vercel), or when the browser opts out.
 */
export function trackVisit(visit: Visit = { href: location.href, title: document.title, referrer: document.referrer }, send: typeof fetch = fetch) {
  const apiUrl = (import.meta.env.VITE_OPENPANEL_API_URL ?? '').trim().replace(/\/+$/, '')
  const clientId = (import.meta.env.VITE_OPENPANEL_CLIENT_ID ?? '').trim()
  if (!isDemo() || !apiUrl || !clientId || optedOut()) return
  const payload = { name: 'screen_view', properties: { __path: visit.href, __title: visit.title, __referrer: visit.referrer } }
  send(`${apiUrl}/track`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'openpanel-client-id': clientId },
    body: JSON.stringify({ type: 'track', payload }),
    keepalive: true,
  }).catch(() => {})
}
