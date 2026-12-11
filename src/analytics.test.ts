import { afterEach, describe, expect, it, vi } from 'vitest'
import { trackVisit, type Visit } from './analytics'

const visit: Visit = { href: 'https://demo.example/?utm_source=facebook', title: 'Trafficity', referrer: 'https://facebook.com/' }

function demo(variables: Record<string, string>, nav: Record<string, unknown> = {}) {
  for (const [nom, valeur] of Object.entries(variables)) vi.stubEnv(nom, valeur)
  vi.stubGlobal('navigator', nav)
  const send = vi.fn(() => Promise.resolve(new Response()))
  trackVisit(visit, send)
  return send
}

const complete = { VITE_DEMO: '1', VITE_OPENPANEL_API_URL: 'https://stats.example/', VITE_OPENPANEL_CLIENT_ID: 'client-1' }

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('trackVisit', () => {
  it('sends one screen_view with the page address, title and referrer', () => {
    const send = demo(complete)
    expect(send).toHaveBeenCalledOnce()
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://stats.example/track')
    expect(init.headers).toMatchObject({ 'openpanel-client-id': 'client-1' })
    expect(JSON.parse(init.body as string)).toEqual({
      type: 'track',
      payload: { name: 'screen_view', properties: { __path: visit.href, __title: visit.title, __referrer: visit.referrer } },
    })
  })

  it('sends nothing outside the web demo or without both variables', () => {
    expect(demo({ ...complete, VITE_DEMO: '' })).not.toHaveBeenCalled()
    expect(demo({ ...complete, VITE_OPENPANEL_API_URL: '' })).not.toHaveBeenCalled()
    expect(demo({ ...complete, VITE_OPENPANEL_CLIENT_ID: ' ' })).not.toHaveBeenCalled()
  })

  it('sends nothing when the browser asks not to be tracked', () => {
    expect(demo(complete, { globalPrivacyControl: true })).not.toHaveBeenCalled()
    expect(demo(complete, { doNotTrack: '1' })).not.toHaveBeenCalled()
  })
})
