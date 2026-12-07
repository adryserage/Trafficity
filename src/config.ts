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

/** OSM proxy of the web demo (`services/osm-proxy/`), without trailing slash. When set, cells are imported through it instead of `OVERPASS_URLS`. */
export const OSM_PROXY_URL = (import.meta.env?.VITE_OSM_PROXY_URL ?? '').trim().replace(/\/+$/, '')

/** How long a cached Overpass answer stays valid, in days. */
export const OVERPASS_CACHE_DAYS = Number(import.meta.env?.VITE_OVERPASS_CACHE_DAYS) || 30
