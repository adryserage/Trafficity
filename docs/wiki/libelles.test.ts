// The getting-started pages quote the labels of the screen. Each quoted label must exist in the code of the
// interface, and the English page and its French twin must walk through the same steps with the same labels, in the
// same order.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

const wiki = import.meta.dirname
const src = join(import.meta.dirname, '../../src')

/** Typographic apostrophes and non-breaking spaces written the way the pages write them. */
const normalise = (texte: string) => texte.replace(/[’‘]/g, "'").replace(/[  ]/g, ' ')

function sources(dossier: string): string[] {
  return readdirSync(dossier).flatMap((nom: string) => {
    const chemin = join(dossier, nom)
    if (statSync(chemin).isDirectory()) return sources(chemin)
    return /\.tsx?$/.test(nom) && !/\.test\.tsx?$/.test(nom) ? [chemin] : []
  })
}
const code = normalise(sources(src).map((f) => readFileSync(f, 'utf8')).join('\n'))

/**
 * Quotes the code does not hold in one piece: labels filled in with example values, built from a template
 * (`Cases voisines : ${done} sur ${total}`, `À {hour} h`, the sector summary), and the demo header, split
 * across two JSX nodes in `Sidebar.tsx`.
 */
const EXCEPTIONS = new Set(['Cases voisines : 3 sur 8', 'À 8 h réseau actuel', '17 lignes, 1 changement', 'Trafficity · démo'])

const page = (nom: string) => normalise(readFileSync(join(wiki, nom), 'utf8'))
const citationsFr = (texte: string) => [...texte.matchAll(/«\s*([^»]+?)\s*»/g)].map((m) => m[1])
const citationsEn = (texte: string) => [...texte.matchAll(/"([^"\n]+)"/g)].map((m) => m[1])
const etapes = (texte: string) => [...texte.matchAll(/^## (\d+)\. /gm)].map((m) => m[1])

/** The label the code must contain: a quote ending a sentence keeps its period in the page only. */
const libelle = (citation: string) => citation.replace(/\.$/, '')

/** The code searched for labels: a string, or a stand-in that counts the searches. */
type Code = Pick<string, 'includes'>

/** Answers of `includes`, per code then per label: each search reads the whole code. */
const recherches = new Map<Code, Map<string, boolean>>()

function libellesAbsents(citations: string[], texteCode: Code): string[] {
  const connus = recherches.get(texteCode) ?? new Map<string, boolean>()
  recherches.set(texteCode, connus)
  return citations.filter((c) => {
    if (EXCEPTIONS.has(c)) return false
    const cherche = libelle(c)
    let present = connus.get(cherche)
    if (present === undefined) connus.set(cherche, (present = texteCode.includes(cherche)))
    return !present
  })
}

describe('libellesAbsents et libelle', () => {
  // A tiny alphabet, so that generated labels repeat and are sometimes found in the generated code.
  const texte = (maxLength: number) => fc.string({ unit: fc.constantFrom('a', 'b', ' ', '.'), maxLength })
  const citation = fc.oneof(texte(4), fc.constantFrom(...EXCEPTIONS))
  const listes = fc.array(fc.array(citation, { maxLength: 12 }), { maxLength: 6 })
  const sansCache = (citations: string[], texteCode: string) =>
    citations.filter((c) => !EXCEPTIONS.has(c) && !texteCode.includes(libelle(c)))

  it('cherche chaque libellé distinct au plus une fois dans un même code', async () => {
    await fc.assert(
      fc.property(listes, texte(30), (suite, contenu) => {
        const cherches: string[] = []
        const compteur: Code = { includes: (l) => (cherches.push(l), contenu.includes(l)) }
        for (const citations of suite) libellesAbsents(citations, compteur)
        expect(cherches.length).toBe(new Set(cherches).size)
      }),
    )
  })

  it("rend les mêmes citations qu'une version sans cache, dans l'ordre et avec les répétitions", async () => {
    await fc.assert(
      fc.property(listes, texte(30), (suite, contenu) => {
        for (const citations of suite) {
          expect(libellesAbsents(citations, contenu)).toEqual(sansCache(citations, contenu))
        }
      }),
    )
  })

  it('ne partage aucune réponse entre deux codes interrogés en alternance', async () => {
    await fc.assert(
      fc.property(listes, texte(30), texte(30), (suite, un, autre) => {
        for (const citations of suite) {
          for (const contenu of [un, autre, un]) {
            expect(libellesAbsents(citations, contenu)).toEqual(sansCache(citations, contenu))
          }
        }
      }),
    )
  })

  it('ne signale jamais une exception', async () => {
    await fc.assert(
      fc.property(fc.array(citation), texte(30), (citations, contenu) => {
        expect(libellesAbsents(citations, contenu).filter((c) => EXCEPTIONS.has(c))).toEqual([])
      }),
    )
  })

  it('libelle retire au plus un point final', async () => {
    await fc.assert(
      fc.property(fc.oneof(fc.string(), texte(8)), (x) => {
        expect(libelle(`${x}.`)).toBe(x)
        expect(libelle(x)).toBe(x.endsWith('.') ? x.slice(0, -1) : x)
      }),
    )
  })
})

describe('Prise en main : libellés cités', () => {
  const fr = page('fr-Prise-en-main.md')

  it('chaque texte entre « » existe dans src/', () => {
    const citations = citationsFr(fr)
    expect(citations.length).toBeGreaterThan(30)
    expect(libellesAbsents(citations, code)).toEqual([])
  })

  it('un libellé inventé est rejeté, quelle que soit sa place dans la page', () => {
    const citations = citationsFr(fr)
    for (const faux of ['Camions-km', 'Mettre en pause', 'Supprimer ce changement']) {
      for (let i = 0; i <= citations.length; i++) {
        const avec = [...citations.slice(0, i), faux, ...citations.slice(i)]
        expect(libellesAbsents(avec, code)).toEqual([faux])
      }
    }
  })

  it('chaque exception tolérée est encore citée par la page', () => {
    const citations = new Set(citationsFr(fr))
    for (const g of EXCEPTIONS) expect(citations.has(g), g).toBe(true)
  })
})

describe('Getting started et sa jumelle fr-Prise-en-main', () => {
  const en = page('Getting-started.md')
  const fr = page('fr-Prise-en-main.md')

  it('ont les mêmes étapes', () => {
    expect(etapes(en)).toEqual(etapes(fr))
    expect(etapes(fr).length).toBeGreaterThan(0)
  })

  it('citent les mêmes libellés français, dans le même ordre', () => {
    expect(citationsEn(en)).toEqual(citationsFr(fr))
  })
})

/**
 * The progress bars of an import, in the order `JobStatus` in `src/ui/Sidebar.tsx` stacks them. The neighbouring
 * squares bar is built from a template: it is matched on its fixed start.
 */
const BARRES = [
  "Étape 1 sur 2 : rues, feux et panneaux d'arrêt",
  "Étape 2 sur 2 : immeubles, commerces et lignes d'autobus",
  'Cases voisines : ',
  'Simulation de la journée, heure par heure',
]
/** The bars a getting-started page must quote; the neighbouring squares bar may be left out. */
const OBLIGATOIRES = [0, 1, 3]
/** How the pages quote each bar. */
const CITATIONS_BARRES = BARRES.map((b, i) => (i === 2 ? 'Cases voisines : 3 sur 8' : b))

/** Rank in `BARRES` of each quoted bar, in the order of the page. Other quotes are skipped. */
const barresCitees = (citations: string[]) =>
  citations.map((c) => BARRES.findIndex((b) => libelle(c).startsWith(b))).filter((r) => r >= 0)
const dansLOrdre = (rangs: number[]) => rangs.every((r, i) => i === 0 || rangs[i - 1] < r)
const barresManquantes = (rangs: number[]) => OBLIGATOIRES.filter((r) => !rangs.includes(r)).map((r) => BARRES[r])

/** Inserts `ajouts`, in their order, at the given places of `citations` (one place per added quote). */
function inserer(citations: string[], ajouts: string[], places: number[]): string[] {
  const resultat = [...citations]
  const triees = places.map((p) => p % (citations.length + 1)).sort((a, b) => a - b)
  ajouts.forEach((a, k) => resultat.splice(triees[k] + k, 0, a))
  return resultat
}

describe("Prise en main : barres d'avancement de l'import", () => {
  const pages = { fr: citationsFr(page('fr-Prise-en-main.md')), en: citationsEn(page('Getting-started.md')) }
  const sidebar = normalise(readFileSync(join(src, 'ui/Sidebar.tsx'), 'utf8'))

  it("BARRES suit l'ordre de Sidebar.tsx et chaque libellé existe dans src/", () => {
    const positions = ['label={job.label}', ...BARRES.slice(1)].map((b) => sidebar.indexOf(b))
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect(dansLOrdre(positions)).toBe(true)
    expect(code.includes(BARRES[0])).toBe(true)
  })

  it.each(['fr', 'en'] as const)("la page %s cite chaque barre de l'import, dans l'ordre du code", (langue) => {
    const rangs = barresCitees(pages[langue])
    expect(barresManquantes(rangs)).toEqual([])
    expect(dansLOrdre(rangs), rangs.join(',')).toBe(true)
  })

  it('les pages jumelles citent les barres dans le même ordre', () => {
    expect(barresCitees(pages.en)).toEqual(barresCitees(pages.fr))
  })

  it('toute permutation des barres insérée dans la page est rejetée sauf celle du code', async () => {
    const autres = pages.fr.filter((c) => barresCitees([c]).length === 0)
    await fc.assert(
      fc.property(
        fc.shuffledSubarray([0, 1, 2, 3], { minLength: 4, maxLength: 4 }),
        fc.array(fc.nat(), { minLength: 4, maxLength: 4 }),
        (ordre, places) => {
          const avec = inserer(autres, ordre.map((r) => CITATIONS_BARRES[r]), places)
          expect(barresCitees(avec)).toEqual(ordre)
          expect(dansLOrdre(barresCitees(avec))).toBe(ordre.every((r, i) => r === i))
        },
      ),
    )
  })

  it('toute barre obligatoire retirée de la page est signalée', async () => {
    const autres = pages.fr.filter((c) => barresCitees([c]).length === 0)
    await fc.assert(
      fc.property(fc.subarray([0, 1, 2, 3]), fc.array(fc.nat(), { minLength: 4, maxLength: 4 }), (gardees, places) => {
        const avec = inserer(autres, gardees.map((r) => CITATIONS_BARRES[r]), places)
        expect(dansLOrdre(barresCitees(avec))).toBe(true)
        expect(barresManquantes(barresCitees(avec))).toEqual(OBLIGATOIRES.filter((r) => !gardees.includes(r)).map((r) => BARRES[r]))
      }),
    )
  })
})
