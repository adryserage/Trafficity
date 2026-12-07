import { readFileSync } from 'node:fs'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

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

  it("lit la valeur du service overpass, quelle qu'elle soit", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000_000 }), (s) => {
        const variant = compose.replace(/OVERPASS_UPDATE_SLEEP: '\d+'/, `OVERPASS_UPDATE_SLEEP: '${s}'`)
        expect(updateSleep(variant)).toBe(s)
        expect(updateSleep(variant)! >= GEOFABRIK_DIFF_PERIOD_S).toBe(s >= GEOFABRIK_DIFF_PERIOD_S)
      }),
    )
  })

  it("rend l'entier injecté dans le service overpass, avec ou sans guillemets", () => {
    fc.assert(
      fc.property(fc.nat({ max: 1_000_000_000 }), fc.boolean(), (s, quoted) => {
        const value = quoted ? `'${s}'` : `${s}`
        const variant = compose.replace(/OVERPASS_UPDATE_SLEEP: '\d+'/, `OVERPASS_UPDATE_SLEEP: ${value}`)
        expect(updateSleep(variant)).toBe(s)
      }),
    )
  })

  it('ignore la même clé placée dans un autre service', () => {
    const expected = updateSleep(compose)
    fc.assert(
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
