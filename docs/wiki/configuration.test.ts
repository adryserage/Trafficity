// The Configuration pages list every environment variable the code reads, with its default. The variable names are
// read from the sources (`import.meta.env.VITE_*` in `src/`, `env.NAME`, `env['NAME']` and `num('NAME', …)` in the OSM
// proxy, `process.env.PORT` in its server), so a variable added to the code fails this test until both pages list it.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { MAX_GROUP_CELLS } from '../../src/engine/osm'
import { MAP_STYLE_URL, osmProxyUrl, OVERPASS_CACHE_DAYS, OVERPASS_URLS } from '../../src/config'
import { isDemo } from '../../src/state/demo'
import { gtfsPreloadEnabled } from '../../src/state/gtfsPreload'
import { groupsEnabled } from '../../src/state/group'

const racine = join(import.meta.dirname, '../..')
const lire = (chemin: string) => readFileSync(join(racine, chemin), 'utf8')

/** Source files under `dossier`, tests left out. */
function sources(dossier: string): string[] {
  return readdirSync(join(racine, dossier)).flatMap((nom) => {
    const chemin = `${dossier}/${nom}`
    if (statSync(join(racine, chemin)).isDirectory()) return sources(chemin)
    return /\.tsx?$/.test(nom) && !/\.test\.tsx?$/.test(nom) ? [chemin] : []
  })
}

type Valeur = string | number | boolean

/** Variables of the application and the value the code takes when they are not set. */
function variablesApplication(): Map<string, Valeur> {
  const noms = new Set(sources('src').flatMap((f) => [...lire(f).matchAll(/import\.meta\.env\??\.(VITE_[A-Z0-9_]+)/g)].map((m) => m[1])))
  const defauts: Record<string, Valeur> = {
    VITE_MAP_STYLE_URL: MAP_STYLE_URL,
    VITE_OVERPASS_URLS: OVERPASS_URLS.join(','),
    VITE_OSM_PROXY_URL: osmProxyUrl(),
    VITE_OVERPASS_CACHE_DAYS: OVERPASS_CACHE_DAYS,
    VITE_SECTOR_GROUPS: groupsEnabled(),
    VITE_DEMO: isDemo(),
    VITE_GTFS_PRELOAD: gtfsPreloadEnabled(),
    VITE_OPENPANEL_API_URL: '',
    VITE_OPENPANEL_CLIENT_ID: '',
  }
  return new Map([...noms].map((nom) => [nom, nom in defauts ? defauts[nom] : `(valeur par défaut de ${nom} à déclarer dans ce test)`]))
}

/** Variables of the proxy and their default, read from the way the code writes them. */
function variablesProxy(): Map<string, Valeur> {
  const proxy = lire('services/osm-proxy/proxy.ts')
  const texte = `${proxy}\n${lire('services/osm-proxy/server.ts')}`
  const noms = new Set([...texte.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g), ...texte.matchAll(/\benv\['([A-Z][A-Z0-9_]*)'\]/g), ...texte.matchAll(/\bnum\('([A-Z][A-Z0-9_]*)',/g)].map((m) => m[1]))
  const defauts = new Map<string, Valeur>()
  for (const [, nom, defaut] of proxy.matchAll(/\bnum\('([A-Z0-9_]+)',\s*(\d+)\s*[,)]/g)) defauts.set(nom, Number(defaut))
  // `env.NAME === 'oui'` turns a feature on: off by default.
  for (const [, nom] of texte.matchAll(/\benv\.([A-Z][A-Z0-9_]*) === 'oui'/g)) defauts.set(nom, false)
  for (const [, nom, nombre, texteDefaut] of texte.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\)?\s*(?:\|\||\?\?)\s*(?:(\d+)|'([^']*)')/g)) defauts.set(nom, nombre !== undefined ? Number(nombre) : texteDefaut)
  return new Map([...noms].map((nom) => [nom, defauts.get(nom) ?? `(valeur par défaut de ${nom} introuvable dans le code)`]))
}

type Langue = 'en' | 'fr'
const mots = {
  en: { aucun: 'none', actif: 'on', inactif: 'off' },
  fr: { aucun: 'aucun', actif: 'activé', inactif: 'désactivé' },
}

/** What the Default cell of a row must start with or contain. */
function attendu(valeur: Valeur, langue: Langue): { debut?: string; contient?: string } {
  if (typeof valeur === 'boolean') return { debut: valeur ? mots[langue].actif : mots[langue].inactif }
  if (valeur === '') return { debut: mots[langue].aucun }
  return { contient: `\`${valeur}\`` }
}

/** Rows `| `NAME` | effect | default |` of a page, by variable name. */
function lignes(page: string): Map<string, { ligne: string; defaut: string }> {
  const resultat = new Map<string, { ligne: string; defaut: string }>()
  for (const ligne of page.split('\n')) {
    const m = /^\|\s*`([A-Z][A-Z0-9_]*)`\s*\|(.*)\|\s*$/.exec(ligne)
    if (m) resultat.set(m[1], { ligne, defaut: m[2].split('|').pop()!.trim() })
  }
  return resultat
}

/** Problems of a page: a variable of the code missing from it, a variable it lists that the code does not read, a default that differs. */
function problemes(page: string, langue: Langue): string[] {
  const lues = lignes(page)
  const code = new Map([...variablesApplication(), ...variablesProxy()])
  const resultat: string[] = []
  for (const [nom, valeur] of code) {
    const ligne = lues.get(nom)
    if (!ligne) {
      resultat.push(`${nom} : absente de la page`)
      continue
    }
    const { debut, contient } = attendu(valeur, langue)
    if (debut !== undefined && !ligne.defaut.startsWith(debut)) resultat.push(`${nom} : le défaut devrait commencer par « ${debut} »`)
    if (contient !== undefined && !ligne.defaut.includes(contient)) resultat.push(`${nom} : le défaut devrait contenir ${contient}`)
  }
  for (const nom of lues.keys()) if (!code.has(nom)) resultat.push(`${nom} : la page la liste, le code ne la lit pas`)
  return resultat
}

/** Variables the proxy's Compose file does not pass on (the file sets `OVERPASS_URL` itself). */
function nonTransmises(): string[] {
  const compose = lire('services/osm-proxy/docker-compose.yml')
  const bloc = compose.slice(compose.indexOf('\n  osm-proxy:'))
  const environnement = bloc.slice(bloc.indexOf('environment:')).split('\n').slice(1)
  const transmises = new Set<string>()
  for (const ligne of environnement) {
    if (/^ {6}#/.test(ligne)) continue
    const m = /^ {6}([A-Z][A-Z0-9_]*):/.exec(ligne)
    if (!m) break
    transmises.add(m[1])
  }
  return [...variablesProxy().keys()].filter((nom) => !transmises.has(nom))
}

const pages: [string, Langue][] = [
  ['docs/wiki/Configuration.md', 'en'],
  ['docs/wiki/fr-Configuration.md', 'fr'],
]

describe('pages Configuration', () => {
  it('read the variables of the code', () => {
    expect([...variablesApplication().keys()].sort()).toEqual(['VITE_DEMO', 'VITE_GTFS_PRELOAD', 'VITE_MAP_STYLE_URL', 'VITE_OPENPANEL_API_URL', 'VITE_OPENPANEL_CLIENT_ID', 'VITE_OSM_PROXY_URL', 'VITE_OVERPASS_CACHE_DAYS', 'VITE_OVERPASS_URLS', 'VITE_SECTOR_GROUPS'])
    expect([...variablesProxy().keys()].sort()).toEqual(['ALLOWED_ORIGINS', 'CACHE_HOURS', 'CACHE_MAX_MB', 'GTFS_ACTIVE', 'GTFS_DIR', 'MAX_CONCURRENT', 'MAX_QUEUE', 'OVERPASS_URL', 'PORT', 'RATE_LIMIT_PER_MIN', 'RELAIS_SECRET', 'UPSTREAM_TIMEOUT_S'])
  })

  for (const [chemin, langue] of pages) {
    describe(chemin, () => {
      const page = lire(chemin)

      it('list every variable of the code with its default, and no other', () => {
        expect(problemes(page, langue)).toEqual([])
      })

      it('say that the VITE_ variables are public', () => {
        expect(page).toMatch(langue === 'en' ? /Anyone who opens the site can read them: never put a key or a secret/ : /Toute personne qui ouvre le site peut les lire : n'y mettez jamais de clé ni de secret/)
      })

      it('name every variable the Compose file does not pass on', () => {
        const paragraphe = page.split('\n\n').find((p) => p.includes('docker-compose.yml')) ?? ''
        for (const nom of nonTransmises()) expect(paragraphe, nom).toContain(`\`${nom}\``)
      })

      it('fail when a row is removed or its default changed, whichever the variable', async () => {
        const noms = [...new Map([...variablesApplication(), ...variablesProxy()]).keys()]
        await fc.assert(
          fc.property(fc.constantFrom(...noms), fc.string({ minLength: 1, maxLength: 12 }).filter((s) => !/[|`\n]/.test(s)), (nom, bruit) => {
            const ligne = lignes(page).get(nom)!.ligne
            const sansLigne = page.replace(`${ligne}\n`, '')
            expect(problemes(sansLigne, langue).some((p) => p.startsWith(`${nom} :`))).toBe(true)
            const cellules = ligne.split('|')
            cellules[cellules.length - 2] = ` \`${bruit}x\` `
            const modifiee = page.replace(ligne, cellules.join('|'))
            expect(problemes(modifiee, langue).some((p) => p.startsWith(`${nom} :`))).toBe(true)
          }),
          { numRuns: 60 },
        )
      })

      it('fail on a variable the code does not read', () => {
        const ligne = lignes(page).get('MAX_QUEUE')!.ligne
        expect(problemes(page.replace(ligne, `${ligne}\n${ligne.replace('MAX_QUEUE', 'MAX_FILE')}`), langue)).toContain('MAX_FILE : la page la liste, le code ne la lit pas')
      })
    })
  }
})

describe('.env.example', () => {
  it('gives the group size the code allows', () => {
    expect(/de 2 à (\d+) cases/.exec(lire('.env.example'))?.[1]).toBe(String(MAX_GROUP_CELLS))
  })
})
