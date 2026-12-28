// The getting-started pages name the icon-only buttons by the label shown on hover. Every `icon-button` of
// the interface must therefore carry a `title` equal to its `aria-label`, and that label must not be empty.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

const ui = join(import.meta.dirname, '../../src/ui')

function sources(dossier: string): string[] {
  return readdirSync(dossier).flatMap((nom: string) => {
    const chemin = join(dossier, nom)
    if (statSync(chemin).isDirectory()) return sources(chemin)
    return /\.tsx$/.test(nom) && !/\.test\.tsx$/.test(nom) ? [chemin] : []
  })
}

/** Index just past the closing delimiter of a `{…}` expression or a quoted string starting at `debut`. */
function finValeur(texte: string, debut: number): number {
  const ouvrant = texte[debut]
  if (ouvrant === '"' || ouvrant === "'") return texte.indexOf(ouvrant, debut + 1) + 1
  let profondeur = 0
  let i = debut
  while (i < texte.length) {
    const c = texte[i]
    if (c === '"' || c === "'" || c === '`') {
      i = texte.indexOf(c, i + 1) + 1
      continue
    }
    if (c === '{') profondeur++
    if (c === '}' && --profondeur === 0) return i + 1
    i++
  }
  return texte.length
}

/** Attributes of each `<button …>` opening tag, as written in the source (`"…"` or `{…}`). */
function boutons(texte: string): Map<string, string>[] {
  const resultat: Map<string, string>[] = []
  for (const m of texte.matchAll(/<button\b/g)) {
    const attributs = new Map<string, string>()
    let i = m.index + m[0].length
    while (i < texte.length && texte[i] !== '>') {
      const nom = /^\s*([\w-]+)=/.exec(texte.slice(i))
      if (!nom) {
        i++
        continue
      }
      const debut = i + nom[0].length
      const fin = finValeur(texte, debut)
      attributs.set(nom[1], texte.slice(debut, fin))
      i = fin
    }
    resultat.push(attributs)
  }
  return resultat
}

const estIconButton = (b: Map<string, string>) => /^["{`']*icon-button\b/.test(b.get('className') ?? '')
const labelVide = (valeur: string) => /^(""|''|\{\s*(""|''|``)?\s*\})$/.test(valeur)

/** Icon buttons whose `title` is missing or differs from their `aria-label`, or whose `aria-label` is empty. */
function defauts(texte: string): string[] {
  return boutons(texte)
    .filter(estIconButton)
    .filter((b) => {
      const label = b.get('aria-label')
      return label === undefined || labelVide(label) || b.get('title') !== label
    })
    .map((b) => b.get('aria-label') ?? '(sans aria-label)')
}

describe('Boutons à icône seule de src/ui/', () => {
  const fichiers = sources(ui)

  it('ont un nom accessible non vide et une info-bulle identique', () => {
    const icones = fichiers.flatMap((f) => boutons(readFileSync(f, 'utf8')).filter(estIconButton))
    expect(icones.length).toBeGreaterThanOrEqual(4)
    const fautifs = fichiers.flatMap((f) => defauts(readFileSync(f, 'utf8')).map((d) => `${f.slice(ui.length + 1)} : ${d}`))
    expect(fautifs).toEqual([])
  })

  const expression = fc.oneof(
    fc.stringMatching(/^[A-Za-zÀ-ÿ ]{1,20}$/).map((s) => `"${s}"`),
    fc.stringMatching(/^[A-Za-z ]{1,12}$/).map((s) => `{\`${s} \${x.name}\`}`),
    fc.tuple(fc.stringMatching(/^[A-Za-z]{1,8}$/), fc.stringMatching(/^[A-Za-z]{1,8}$/)).map(([a, b]) => `{p ? '${a}' : '${b}'}`),
  )
  const autres = fc.constantFrom('', ' onClick={() => set({ a: { b: 1 } })}', ' disabled', ' type="button"')
  const bouton = (attributs: string[]) => `<button ${attributs.join(' ')}>\n  <Icone size={18} />\n</button>`

  it('accepte tout bouton dont le title reprend l’aria-label, dans n’importe quel ordre', async () => {
    await fc.assert(
      fc.property(expression, autres, fc.boolean(), (label, autre, titreAvant) => {
        const attributs = [`className="icon-button"${autre}`, `aria-label=${label}`]
        attributs.splice(titreAvant ? 1 : 2, 0, `title=${label}`)
        expect(defauts(bouton(attributs))).toEqual([])
      }),
    )
  })

  it('rejette un title absent ou différent, et un aria-label vide', async () => {
    await fc.assert(
      fc.property(expression, expression, autres, (label, autreLabel, autre) => {
        fc.pre(label !== autreLabel)
        const base = `className="icon-button close"${autre} aria-label=${label}`
        expect(defauts(bouton([base]))).toEqual([label])
        expect(defauts(bouton([base, `title=${autreLabel}`]))).toEqual([label])
        expect(defauts(bouton([`className="icon-button" aria-label="" title=""`]))).toHaveLength(1)
      }),
    )
  })

  it('ignore les boutons qui ne sont pas des icon-button', async () => {
    await fc.assert(
      fc.property(expression, (label) => {
        expect(defauts(bouton([`className="primary"`, `aria-label=${label}`]))).toEqual([])
      }),
    )
  })
})

// The getting-started pages must name these icon buttons as the label shown on hover, in the same sentence.
const wiki = import.meta.dirname
const pages = [
  { fichier: 'fr-Prise-en-main.md', survol: /au survol/ },
  { fichier: 'Getting-started.md', survol: /\bhover\b/i },
]
const libellesIcones = ['Arrêter les véhicules', 'Annuler ce changement']

/** Sentences of `texte` that cite one of `libelles` without matching `survol`. */
function sansSurvol(texte: string, libelles: string[], survol: RegExp): string[] {
  return texte
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((phrase) => libelles.some((l) => phrase.includes(l)) && !survol.test(phrase))
}

describe('Pages de prise en main : boutons à icône seule', () => {
  for (const { fichier, survol } of pages) {
    it(`${fichier} nomme chaque icône par son libellé au survol`, () => {
      const texte = readFileSync(join(wiki, fichier), 'utf8')
      for (const l of libellesIcones) expect(texte).toContain(l)
      expect(sansSurvol(texte, libellesIcones, survol)).toEqual([])
    })
  }

  const mots = fc.stringMatching(/^([a-z][a-z ,]{0,29})?$/)

  it('repère toute phrase qui cite le libellé sans parler du survol, et elle seule', async () => {
    await fc.assert(
      fc.property(mots, mots, fc.constantFrom(...libellesIcones), fc.boolean(), (avant, apres, libelle, avecSurvol) => {
        const phrase = `Le ${avant} « ${libelle} »${avecSurvol ? ' au survol' : ''}${apres}.`
        const texte = `Une phrase sans libellé. ${phrase} Une autre phrase au survol.`
        expect(sansSurvol(texte, libellesIcones, /au survol/)).toEqual(avecSurvol ? [] : [phrase])
      }),
    )
  })
})
