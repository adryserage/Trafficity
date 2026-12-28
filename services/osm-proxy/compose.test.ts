import { readFileSync } from 'node:fs'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// Geofabrik publie les diffs du Québec une fois par jour : un intervalle plus court
// fait échouer les téléchargements et remplit les journaux d'Overpass.
const GEOFABRIK_DIFF_PERIOD_S = 86_400

const compose = readFileSync(new URL('./docker-compose.yml', import.meta.url), 'utf8')

/** Valeur de OVERPASS_UPDATE_SLEEP dans le bloc du service overpass, ou null si absente. */
function updateSleep(yaml: string): number | null {
  const service = /^ {2}overpass:\n((?: {4}.*\n|\s*\n)*)/m.exec(yaml)
  if (!service) return null
  const value = /^\s+OVERPASS_UPDATE_SLEEP:\s*'?(\d+)'?\s*$/m.exec(service[1])
  return value ? Number(value[1]) : null
}

describe('docker-compose.yml du proxy OSM', () => {
  it("n'interroge pas Geofabrik plus souvent qu'il ne publie de diffs", () => {
    const sleep = updateSleep(compose)
    expect(sleep).not.toBeNull()
    expect(sleep).toBeGreaterThanOrEqual(GEOFABRIK_DIFF_PERIOD_S)
  })

  it("lit la valeur du service overpass, quelle qu'elle soit", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000_000 }), (s) => {
        const variant = compose.replace(/OVERPASS_UPDATE_SLEEP: '\d+'/, `OVERPASS_UPDATE_SLEEP: '${s}'`)
        expect(updateSleep(variant)).toBe(s)
        expect(updateSleep(variant)! >= GEOFABRIK_DIFF_PERIOD_S).toBe(s >= GEOFABRIK_DIFF_PERIOD_S)
      }),
    )
  })

  it("rend l'entier injecté dans le service overpass, avec ou sans guillemets", async () => {
    await fc.assert(
      fc.property(fc.nat({ max: 1_000_000_000 }), fc.boolean(), (s, quoted) => {
        const value = quoted ? `'${s}'` : `${s}`
        const variant = compose.replace(/OVERPASS_UPDATE_SLEEP: '\d+'/, `OVERPASS_UPDATE_SLEEP: ${value}`)
        expect(updateSleep(variant)).toBe(s)
      }),
    )
  })

  it('ignore la même clé placée dans un autre service', async () => {
    const expected = updateSleep(compose)
    await fc.assert(
      fc.property(fc.nat({ max: 1_000_000_000 }), fc.boolean(), fc.boolean(), (s, quoted, before) => {
        const value = quoted ? `'${s}'` : `${s}`
        // Un service ajouté avant overpass, ou osm-proxy qui le suit.
        const variant = before
          ? compose.replace(
              /^services:\n/m,
              `services:\n  autre:\n    environment:\n      OVERPASS_UPDATE_SLEEP: ${value}\n\n`,
            )
          : compose.replace(/^( {4}environment:\n)( {6}OVERPASS_URL:)/m, `$1      OVERPASS_UPDATE_SLEEP: ${value}\n$2`)
        expect(variant).not.toBe(compose)
        expect(updateSleep(variant)).toBe(expected)
      }),
    )
  })
})

describe('service de découpage des GTFS', () => {
  interface Service {
    build?: { context: string; dockerfile: string }
    command?: string[]
    environment?: Record<string, string>
    volumes?: string[]
    ports?: unknown
    labels?: unknown
    mem_limit?: string
    cpus?: number
  }
  const { services, volumes } = parse(compose) as { services: Record<string, Service>; volumes: Record<string, unknown> }
  const decoupage = services['gtfs-decoupage']
  const proxy = services['osm-proxy']
  const mebi = (limit: string) => Number(/^(\d+)m$/.exec(limit)?.[1] ?? NaN)

  it('tourne dans son propre service, même image, sa commande et sa limite de mémoire, sans port ni domaine', () => {
    expect(decoupage.build).toEqual(proxy.build)
    expect(decoupage.command).toEqual(['node', 'services/osm-proxy/gtfs-worker.ts'])
    expect(decoupage.ports).toBeUndefined()
    expect(decoupage.labels).toBeUndefined()
    expect(mebi(decoupage.mem_limit!)).toBeGreaterThan(0)
    expect(decoupage.cpus).toBe(1)
    expect(decoupage.volumes).toEqual(['gtfs-data:/data/gtfs'])
    expect(volumes).toHaveProperty('gtfs-data')
  })

  it('laisse au proxy sa limite de 512 Mo et son cache de 256 Mo, et ne lui donne le volume qu’en lecture', () => {
    expect(proxy.mem_limit).toBe('512m')
    expect(proxy.environment!.CACHE_MAX_MB).toBe('${CACHE_MAX_MB:-256}')
    expect(proxy.volumes).toEqual(['gtfs-data:/data/gtfs:ro'])
  })

  it('met les deux services en marche par la même variable GTFS_ACTIVE, vide par défaut', () => {
    expect(decoupage.environment!.GTFS_ACTIVE).toBe('${GTFS_ACTIVE:-}')
    expect(proxy.environment!.GTFS_ACTIVE).toBe('${GTFS_ACTIVE:-}')
  })

  it('note la mesure de mémoire du découpage, avec un pic sous 80 % de la limite', () => {
    const block = /^ {2}gtfs-decoupage:\n((?: {4}.*\n|\s*\n)*)/m.exec(compose)![1]
    const peak = /pic de (\d+) Mio/.exec(block)
    expect(peak, 'mesure absente du commentaire').not.toBeNull()
    expect(Number(peak![1]) / mebi(decoupage.mem_limit!)).toBeLessThan(0.8)
  })
})
