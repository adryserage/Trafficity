// Every internal link of the wiki (page, anchor, image) points to something that exists.
// Pages link to each other the GitHub wiki way, by page name without `.md`: `[Le modèle](Le-modele#niveau-de-service)`.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

const dossier = import.meta.dirname
const pages = readdirSync(dossier).filter((f) => f.endsWith('.md'))

/** Markdown outside fenced code blocks. */
const horsCode = (texte: string) => texte.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '')

/** GitHub heading anchor: lower case, punctuation dropped, spaces to hyphens; a repeated anchor gets -1, -2… */
function ancres(texte: string): Set<string> {
  const vues = new Map<string, number>()
  const resultat = new Set<string>()
  for (const [, titre] of horsCode(texte).matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = titre
      .replace(/`/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-')
    const n = vues.get(base) ?? 0
    vues.set(base, n + 1)
    resultat.add(n === 0 ? base : `${base}-${n}`)
  }
  return resultat
}

/** Targets of the links and images of a page, external links left out. */
function cibles(texte: string): string[] {
  return [...horsCode(texte).matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)]
    .map(([, cible]) => cible)
    .filter((cible) => !/^[a-z][a-z0-9+.-]*:/i.test(cible))
}

/** Discussion categories of the public repository (`discussionCategories` slugs), written here to keep tests offline. */
const slugsConnus = new Set(['announcements', 'general', 'ideas', 'polls', 'q-a', 'show-and-tell'])

/** Slugs of the Discussion category links of a page, in Markdown links or bare URLs. */
function categories(texte: string): string[] {
  return [...horsCode(texte).matchAll(/github\.com\/adryserage\/Trafficity\/discussions\/categories\/([^\s)\]/#?;,.]+)/g)].map(
    ([, slug]) => slug,
  )
}

/** Twin of an English page, read from its first line. */
function jumelleDe(page: string): string | undefined {
  const lien = /^\[[^\]]+\]\(([^)#\s]+)\)$/.exec(readFileSync(join(dossier, page), 'utf8').split('\n')[0])
  return lien ? `${lien[1]}.md` : undefined
}

describe('liens du Wiki', () => {
  it('has pages', () => {
    expect(pages).toContain('Home.md')
    expect(pages).toContain('fr-Accueil.md')
  })

  for (const page of pages) {
    it(`${page} : chaque lien et chaque image existent`, () => {
      const texte = readFileSync(join(dossier, page), 'utf8')
      const manquants: string[] = []
      for (const cible of cibles(texte)) {
        const [chemin, ancre] = cible.split('#') as [string, string | undefined]
        const fichier = chemin === '' ? page : /\.[a-z0-9]+$/i.test(chemin) ? chemin : `${chemin}.md`
        if (/\.md$/i.test(chemin)) {
          manquants.push(`${cible} (lien de page avec .md : le Wiki attend le nom de page seul)`)
          continue
        }
        if (!existsSync(join(dossier, decodeURIComponent(fichier)))) {
          manquants.push(`${cible} (fichier absent)`)
          continue
        }
        if (ancre !== undefined && !ancres(readFileSync(join(dossier, fichier), 'utf8')).has(decodeURIComponent(ancre))) {
          manquants.push(`${cible} (ancre absente)`)
        }
      }
      expect(manquants).toEqual([])
    })
  }

  // Every page is in English with a French twin named `fr-…`. The first line of each page links to its twin, and the
  // twin's first line links back: the pairing is one to one, with no page left without its twin.
  it('pairs every English page with its French twin, both ways', () => {
    const contenu = pages.filter((p) => p !== '_Sidebar.md')
    const jumelle = new Map<string, string>()
    const erreurs: string[] = []
    for (const page of contenu) {
      const premiere = readFileSync(join(dossier, page), 'utf8').split('\n')[0]
      const lien = /^\[[^\]]+\]\(([^)#\s]+)\)$/.exec(premiere)
      if (!lien) {
        erreurs.push(`${page} : la première ligne n'est pas le seul lien vers la jumelle`)
        continue
      }
      jumelle.set(page, `${lien[1]}.md`)
    }
    for (const [page, cible] of jumelle) {
      if (page.startsWith('fr-') === cible.startsWith('fr-')) erreurs.push(`${page} -> ${cible} : même langue`)
      if (!contenu.includes(cible)) erreurs.push(`${page} -> ${cible} : jumelle absente`)
      else if (jumelle.get(cible) !== page) erreurs.push(`${page} -> ${cible} -> ${jumelle.get(cible)} : pas de retour`)
    }
    expect(erreurs).toEqual([])
    expect(contenu.filter((p) => p.startsWith('fr-')).length * 2).toBe(contenu.length)
  })

  // Twin pages show the same screens: the same images, in the same order.
  it('twin pages show the same images, in the same order', () => {
    const images = (page: string) => cibles(readFileSync(join(dossier, page), 'utf8')).filter((c) => /\.(png|jpe?g|gif|svg|webp)$/i.test(c))
    const ecarts: string[] = []
    for (const page of pages.filter((p) => p !== '_Sidebar.md' && !p.startsWith('fr-'))) {
      const jumelle = jumelleDe(page)
      if (jumelle && JSON.stringify(images(page)) !== JSON.stringify(images(jumelle))) ecarts.push(`${page} / ${jumelle}`)
    }
    expect(ecarts).toEqual([])
  })

  it('links only Discussion categories that exist', () => {
    const inconnus = pages.flatMap((page) =>
      categories(readFileSync(join(dossier, page), 'utf8'))
        .filter((slug) => !slugsConnus.has(slug))
        .map((slug) => `${page} : ${slug}`),
    )
    expect(inconnus).toEqual([])
  })

  it('twin pages link the same Discussion categories', () => {
    const ensemble = (page: string) => [...new Set(categories(readFileSync(join(dossier, page), 'utf8')))].sort()
    const ecarts: string[] = []
    for (const page of pages.filter((p) => p !== '_Sidebar.md' && !p.startsWith('fr-'))) {
      const jumelle = jumelleDe(page)
      if (jumelle && JSON.stringify(ensemble(page)) !== JSON.stringify(ensemble(jumelle))) ecarts.push(`${page} / ${jumelle}`)
    }
    expect(ecarts).toEqual([])
  })

  it('extracts any category slug from a Markdown link or a bare URL', async () => {
    const base = 'https://github.com/adryserage/Trafficity/discussions/categories/'
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z0-9-]+$/), fc.string(), (slug, libelle) => {
        const propre = libelle.replace(/[[\]`]/g, '')
        expect(categories(`Voir [${propre}](${base}${slug}) ou ${base}${slug} ; fin.`)).toEqual([slug, slug])
      }),
    )
  })

  it('computes GitHub anchors', () => {
    expect([...ancres('# Feux, arrêts et capacité (HCM)\n## GEH\n## GEH\n```\n# pas un titre\n```')]).toEqual([
      'feux-arrêts-et-capacité-hcm',
      'geh',
      'geh-1',
    ])
  })
})
