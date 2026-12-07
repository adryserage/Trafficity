// Step 5 of the getting-started pages says which colour each difference of the left panel takes. The colour
// comes from `Delta` in `src/ui/Stats.tsx`: with `worseWhenUp`, a rise is red (`worse`) and a fall is blue
// (`better`); without it, the difference has no direction and stays grey. Each page must say the same.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const wiki = import.meta.dirname
const stats = readFileSync(join(import.meta.dirname, '../../src/ui/Stats.tsx'), 'utf8')
const css = readFileSync(join(import.meta.dirname, '../../src/index.css'), 'utf8')

/** Each `<Delta value={shown.… - base.…} … />` of the panel: the figure it compares and whether a rise is worse. */
const deltas = [...stats.matchAll(/<Delta value=\{shown\.([\w.[\]]+) - base\.[\w.[\]]+\}([^/]*)\/>/g)].map((m) => ({
  champ: m[1].split('.').at(-1)!,
  sensible: /\bworseWhenUp\b/.test(m[2]),
}))

/** The words each page uses for a figure of the panel. */
const MOTS: Record<string, { fr: string; en: string }> = {
  trips: { fr: 'déplacements', en: 'trips' },
  avgMinutes: { fr: 'durée', en: 'travel time' },
  carDelayHours: { fr: 'retard', en: 'delay' },
  congestedSlots: { fr: 'tronçons saturés', en: 'saturated links' },
  vehKm: { fr: 'kilomètres', en: 'kilometres' },
}

/** The sentences of step 5, point 3, that name the red, the blue and the grey differences. */
function phrases(nom: string, rouge: RegExp, bleu: RegExp, gris: RegExp) {
  const ligne = readFileSync(join(wiki, nom), 'utf8')
    .split('\n')
    .find((l) => l.startsWith('3. ') && rouge.test(l))
  if (!ligne) return { rouge: '', bleu: '', gris: '' }
  const parties = ligne.split(/(?<=\.) (?=[A-Z])/).map((p) => p.toLowerCase())
  const trouver = (motif: RegExp) => parties.find((p) => motif.test(p)) ?? ''
  return { rouge: trouver(rouge), bleu: trouver(bleu), gris: trouver(gris) }
}

const PAGES = [
  { nom: 'fr-Prise-en-main.md', langue: 'fr' as const, ...phrases('fr-Prise-en-main.md', /en rouge est/i, /en bleu est/i, /en gris/i) },
  { nom: 'Getting-started.md', langue: 'en' as const, ...phrases('Getting-started.md', /in red is/i, /in blue is/i, /grey/i) },
]

describe('couleur annoncée = couleur de l’écran', () => {
  it('lit les écarts du panneau, et chaque chiffre a ses mots dans les pages', () => {
    expect(deltas.length).toBeGreaterThanOrEqual(6)
    expect(deltas.some((d) => d.sensible)).toBe(true)
    expect(deltas.some((d) => !d.sensible)).toBe(true)
    for (const d of deltas) expect(MOTS, `chiffre ${d.champ} sans mots dans le test`).toHaveProperty(d.champ)
  })

  it('le rouge et le bleu sont les classes worse et better du style', () => {
    expect(css).toMatch(/\.delta\.worse\s*\{\s*color:\s*var\(--worse\)/)
    expect(css).toMatch(/\.delta\.better\s*\{\s*color:\s*var\(--better\)/)
    expect(css).toMatch(/--worse:\s*#b3261e/)
    expect(css).toMatch(/--better:\s*#1b64be/)
  })

  describe.each(PAGES)('$nom', (page) => {
    it('nomme une couleur rouge, une bleue et une grise', () => {
      expect(page.rouge).not.toBe('')
      expect(page.bleu).not.toBe('')
      expect(page.gris).not.toBe('')
    })

    it.each(deltas)('$champ : couleur annoncée selon worseWhenUp', ({ champ, sensible }) => {
      const mot = MOTS[champ][page.langue]
      if (sensible) {
        expect(page.rouge).toContain(mot)
        expect(page.bleu).toContain(mot)
        expect(page.gris).not.toContain(mot)
      } else {
        expect(page.gris).toContain(mot)
        expect(page.rouge).not.toContain(mot)
        expect(page.bleu).not.toContain(mot)
      }
    })
  })
})

// Step 3 says which colour the pedestrian crossings take on the map. The colours come from `CROSSING_COLORS` in
// `src/ui/pointLayers.ts`: the fill of a crossing with a signal, the fill of one without, and the border of both.
const points = readFileSync(join(import.meta.dirname, '../../src/ui/pointLayers.ts'), 'utf8')
const constantes = new Map([...points.matchAll(/const (\w+) = '(#[0-9a-f]{6})'/gi)].map((m) => [m[1], m[2].toLowerCase()]))
const passages = /CROSSING_COLORS = \{ signalised: (\w+), unsignalised: (\w+), stroke: (\w+) \}/.exec(points)

/** The words each page uses for a colour of the point layers. */
const NOMS_COULEURS: Record<string, { fr: string; en: string }> = {
  '#d94f70': { fr: 'rose-rouge', en: 'pinkish red' },
  '#f4f1ea': { fr: 'clair', en: 'light' },
}

/** The sentence of step 3 that describes the crossings: the one quoting both crossing labels of the legend. */
const phrasePassages = (nom: string) =>
  readFileSync(join(wiki, nom), 'utf8')
    .split(/(?<=\.) /)
    .find((p) => p.includes('Passage piéton avec feu') && p.includes('Passage piéton sans feu')) ?? ''

describe('couleur des passages piétons = CROSSING_COLORS', () => {
  it('lit les trois couleurs des passages, et chacune a ses mots', () => {
    expect(passages).not.toBeNull()
    for (const nom of passages!.slice(1)) {
      const hex = constantes.get(nom)
      expect(hex, nom).toBeDefined()
      expect(NOMS_COULEURS, `couleur ${hex} sans mots dans le test`).toHaveProperty(hex!)
    }
  })

  it.each([
    { nom: 'fr-Prise-en-main.md', langue: 'fr' as const },
    { nom: 'Getting-started.md', langue: 'en' as const },
  ])('$nom nomme le remplissage avec feu, sans feu et la bordure', ({ nom, langue }) => {
    const phrase = phrasePassages(nom)
    expect(phrase).not.toBe('')
    const [avecFeu, sansFeu, bordure] = passages!.slice(1).map((c) => NOMS_COULEURS[constantes.get(c)!][langue])
    const avant = (libelle: string) => phrase.slice(0, phrase.indexOf(libelle))
    // Each crossing's colour is named between the previous label and its own.
    expect(avant('Passage piéton avec feu')).toContain(avecFeu)
    const entre = phrase.slice(phrase.indexOf('Passage piéton avec feu'), phrase.indexOf('Passage piéton sans feu'))
    expect(entre).toContain(sansFeu)
    expect(entre).toContain(bordure)
  })
})
