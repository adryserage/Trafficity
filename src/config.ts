/** Server addresses, overridable at build time (see .env.example) to point at our own servers. */
const list = (value: string | undefined, fallback: string[]) => {
  const items = value
    ?.split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return items?.length ? items : fallback
}

export const MAP_STYLE_URL = import.meta.env?.VITE_MAP_STYLE_URL || 'https://tiles.openfreemap.org/styles/positron'

/** Overpass servers in order of preference: the next one is only asked when the previous one fails. */
export const OVERPASS_URLS = list(import.meta.env?.VITE_OVERPASS_URLS, ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'])

/**
 * The project's OSM proxy (`services/osm-proxy/`, reached through a relay), asked first by the desktop app. A new
 * address also goes in the `connect-src` of `src-tauri/tauri.conf.json`.
 */
export const DESKTOP_OSM_PROXY_URL = 'https://trafficity-osm.pages.dev'

const inDesktopApp = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/**
 * OSM proxy asked before `OVERPASS_URLS`, without trailing slash: `VITE_OSM_PROXY_URL` (web demo, set in Vercel), else
 * `DESKTOP_OSM_PROXY_URL` in the desktop app. Empty in `npm run dev` and the bench, which ask `OVERPASS_URLS` alone.
 */
export const osmProxyUrl = () => ((import.meta.env?.VITE_OSM_PROXY_URL ?? '').trim() || (inDesktopApp() ? DESKTOP_OSM_PROXY_URL : '')).replace(/\/+$/, '')

const cacheDays = Number(import.meta.env?.VITE_OVERPASS_CACHE_DAYS)

/** How long a cached Overpass answer stays valid, in days. Always above 0. */
export const OVERPASS_CACHE_DAYS = cacheDays > 0 ? cacheDays : 30
