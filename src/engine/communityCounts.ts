// Counts proposed by the community and accepted by review, read from data/communaute/comptages/.
// One JSON file per count site. Every entry keeps its provenance: an entry without source,
// licence, date or method is refused with the file and the field, never skipped.
import type { CountMethod, CountProvenance, CountSite, Mode } from './types'

export const COUNT_METHODS: CountMethod[] = ['manuel', 'tube', 'camera']

export const METHOD_LABEL: Record<CountMethod, string> = { manuel: 'comptage manuel', tube: 'tube pneumatique', camera: 'caméra' }

/** Where to check a community count, under which licence, how and when it was taken, and by whom. */
export function provenanceLabel(p: CountProvenance): string {
  return `source : ${p.reference} (${p.licence}), ${METHOD_LABEL[p.method]} du ${p.date}, proposé par ${p.author}`
}

/** File keys of `debits`, in the order they are written back. */
const MODE_KEYS = { auto: 'car', velo: 'bike', bus: 'transit', camion: 'truck' } as const satisfies Record<string, Mode>
type ModeKey = keyof typeof MODE_KEYS

/** One file of data/communaute/comptages/, as written by a contributor. */
export interface CommunityEntry {
  nom: string
  lat: number
  lon: number
  type: 'segment' | 'noeud'
  source: string
  licence: string
  date: string
  methode: CountMethod
  auteur: string
  /** Vehicles per hour, 24 values (0 h to 23 h), null where nobody counted. */
  debits: Partial<Record<ModeKey, (number | null)[]>>
}

const FIELDS = ['nom', 'lat', 'lon', 'type', 'source', 'licence', 'date', 'methode', 'auteur', 'debits']

/** A real calendar day written AAAA-MM-JJ. */
export function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

/** The site of one file. `file` is the file name, used in the id and in every error. */
export function parseCommunityEntry(file: string, text: string): CountSite {
  const fail = (field: string, problem: string): never => {
    throw new Error(`${file} : champ « ${field} » ${problem}.`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error(`${file} : JSON illisible.`)
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error(`${file} : un objet JSON est attendu.`)
  const e = raw as Record<string, unknown>
  for (const key of Object.keys(e)) if (!FIELDS.includes(key)) fail(key, 'inconnu')
  const str = (field: string): string => {
    const v = e[field]
    if (typeof v !== 'string' || v.trim() === '') fail(field, 'manquant ou vide')
    return v as string
  }
  const number = (field: string, min: number, max: number): number => {
    const v = e[field]
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(field, `doit être un nombre entre ${min} et ${max}`)
    return v as number
  }
  const name = str('nom')
  const lat = number('lat', -90, 90)
  const lon = number('lon', -180, 180)
  const type = str('type')
  if (type !== 'segment' && type !== 'noeud') fail('type', 'doit valoir « segment » ou « noeud »')
  const reference = str('source')
  const licence = str('licence')
  const date = str('date')
  if (!isDay(date)) fail('date', 'doit être une date AAAA-MM-JJ')
  const method = str('methode')
  if (!COUNT_METHODS.includes(method as CountMethod)) fail('methode', `doit valoir ${COUNT_METHODS.map((m) => `« ${m} »`).join(', ')}`)
  const author = str('auteur')
  const debits = e.debits
  if (typeof debits !== 'object' || debits === null || Array.isArray(debits)) fail('debits', 'manquant')
  const hourly: CountSite['hourly'] = {}
  let counted = 0
  for (const [key, series] of Object.entries(debits as Record<string, unknown>)) {
    if (!Object.hasOwn(MODE_KEYS, key)) fail(`debits.${key}`, `inconnu (modes : ${Object.keys(MODE_KEYS).join(', ')})`)
    if (!Array.isArray(series) || series.length !== 24) fail(`debits.${key}`, 'doit avoir 24 valeurs, de 0 h à 23 h')
    for (const v of series as unknown[]) {
      if (v === null) continue
      if (typeof v !== 'number' || !(v >= 0 && v <= Number.MAX_SAFE_INTEGER)) fail(`debits.${key}`, `doit contenir des nombres de 0 à ${Number.MAX_SAFE_INTEGER}, ou null`)
      counted++
    }
    hourly[MODE_KEYS[key as ModeKey]] = series as (number | null)[]
  }
  if (counted === 0) fail('debits', 'ne contient aucun comptage')
  return {
    id: `communaute:${file.replace(/\.json$/, '')}`,
    source: 'communaute',
    name,
    lon,
    lat,
    target: type === 'noeud' ? 'node' : 'segment',
    hourly,
    daily: null,
    year: Number(date.slice(0, 4)),
    provenance: { reference, licence, date, method: method as CountMethod, author },
  }
}

/** The file content of a community site, the inverse of `parseCommunityEntry`. */
export function communityEntry(site: CountSite): CommunityEntry {
  const p = site.provenance
  if (site.source !== 'communaute' || !p) throw new Error(`${site.id} n’est pas un comptage de la communauté.`)
  const debits: CommunityEntry['debits'] = {}
  for (const [key, mode] of Object.entries(MODE_KEYS) as [ModeKey, Mode][]) {
    const series = site.hourly[mode]
    if (series) debits[key] = series
  }
  return {
    nom: site.name,
    lat: site.lat,
    lon: site.lon,
    type: site.target === 'node' ? 'noeud' : 'segment',
    source: p.reference,
    licence: p.licence,
    date: p.date,
    methode: p.method,
    auteur: p.author,
    debits,
  }
}

/**
 * Sites of the files bundled from data/communaute/comptages/, keyed by path. Files whose name starts
 * with `_` are examples for contributors: checked by the tests, never shown in a study.
 */
export function parseCommunityFiles(files: Record<string, string>): CountSite[] {
  return Object.entries(files)
    .map(([path, text]) => ({ file: path.slice(path.lastIndexOf('/') + 1), text }))
    .filter(({ file }) => file.endsWith('.json') && !file.startsWith('_'))
    .sort((a, b) => a.file.localeCompare(b.file))
    .map(({ file, text }) => parseCommunityEntry(file, text))
}

/** The sites inside a bbox (`[ouest, sud, est, nord]`). */
export function communitySitesIn(sites: CountSite[], [w, s, e, n]: [number, number, number, number]): CountSite[] {
  return sites.filter((site) => site.lon >= w && site.lon <= e && site.lat >= s && site.lat <= n)
}
