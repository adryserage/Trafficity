// What search engines and shared links read in the landing page and in the application: addresses, languages, structured data.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { guide } from '../scripts/guide.ts'

const read = (path: string) => readFileSync(join(import.meta.dirname, '..', path), 'utf8')
const SITE = 'https://adryserage.github.io/Trafficity/'
const APP = 'https://trafficity-quebec.vercel.app/'
const PAGES = [
  ['site/index.html', SITE],
  ['site/en/index.html', `${SITE}en/`],
] as const

const one = (html: string, pattern: RegExp) => {
  const found = [...html.matchAll(pattern)]
  expect(found, String(pattern)).toHaveLength(1)
  return found[0][1]
}
const property = (html: string, name: string) => one(html, new RegExp(`<meta property="${name}" content="([^"]+)"`, 'g'))
const alternates = (html: string) => Object.fromEntries([...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]))

describe('le site de présentation', () => {
  it.each(PAGES)('%s a une seule adresse, la même partout', (path, url) => {
    const html = read(path)
    expect(one(html, /<link rel="canonical" href="([^"]+)"/g)).toBe(url)
    expect(property(html, 'og:url')).toBe(url)
    expect(alternates(html)).toEqual({ fr: SITE, en: `${SITE}en/`, 'x-default': SITE })
    one(html, /<h1>([^<]+)<\/h1>/g)
    expect(html).not.toContain('noindex')
    expect(html).toContain(`href="${APP}"`)
  })

  it.each(PAGES)('%s a une image de partage qui existe et des données structurées fidèles à la page', (path, url) => {
    const html = read(path)
    expect(existsSync(join(import.meta.dirname, '..', property(html, 'og:image').replace(SITE, 'site/')))).toBe(true)
    property(html, 'og:image:alt')
    const data = JSON.parse(one(html, /<script type="application\/ld\+json">(.+?)<\/script>/g))
    expect(data).toMatchObject({ '@type': 'SoftwareApplication', url, description: one(html, /<meta name="description" content="([^"]+)"/g) })
    const body = html.slice(html.indexOf('<body>'))
    for (const link of [data.downloadUrl, data.sameAs, data.author.url]) expect(body).toContain(`href="${link}"`)
    expect(body).toContain(data.author.name)
  })

  it('les deux langues ont leur titre et leur description, et le plan de site les liste toutes les deux', () => {
    for (const pattern of [/<title>([^<]+)</g, /<meta name="description" content="([^"]+)"/g]) {
      expect(new Set([...PAGES.map(([path]) => path), 'index.html'].map((path) => one(read(path), pattern))).size).toBe(3)
    }
    expect(sitemap.slice(0, 2)).toEqual(PAGES.map(([, url]) => url))
  })

  it.each([
    ['site/index.html', 'guide/'],
    ['site/en/index.html', 'guide/'],
  ])('%s mène au guide de sa langue, en haut et en bas de la page', (path, href) => {
    expect(read(path).split(`<a href="${href}">`)).toHaveLength(3)
  })
})

const files = guide()
const sitemap = [...files.get('sitemap.xml')!.matchAll(/<loc>([^<]+)</g)].map((m) => m[1])
const guidePages = [...files].filter(([path]) => path.endsWith('.html'))

describe('le guide du site', () => {
  it('a une page par fichier de docs/wiki, toutes dans le plan de site', () => {
    const sources = readdirSync(join(import.meta.dirname, 'wiki')).filter((file) => file.endsWith('.md') && file !== '_Sidebar.md')
    expect(guidePages).toHaveLength(sources.length)
    expect(sitemap.toSorted()).toEqual([SITE, `${SITE}en/`, ...guidePages.map(([path]) => SITE + path.replace('index.html', ''))].toSorted())
  })

  it('donne à chaque page un titre et une description à elle', () => {
    for (const pattern of [/<title>([^<]+)</g, /<meta name="description" content="([^"]+)"/g]) {
      const values = guidePages.map(([, html]) => one(html, pattern))
      expect(new Set(values).size).toBe(values.length)
    }
    for (const [path, html] of guidePages) {
      const { length } = one(html, /<meta name="description" content="([^"]+)"/g)
      expect(length, path).toBeGreaterThan(100)
      expect(length, path).toBeLessThan(170)
    }
  })

  it.each(guidePages)('%s : adresse, langues et liens', (path, html) => {
    const url = SITE + path.replace('index.html', '')
    expect(one(html, /<link rel="canonical" href="([^"]+)"/g)).toBe(url)
    expect(property(html, 'og:url')).toBe(url)
    one(html, /<h1[^>]*>([^<]+)<\/h1>/g)
    one(html, /(aria-current="page")/g)
    const languages = alternates(html)
    expect(languages[path.startsWith('en/') ? 'en' : 'fr']).toBe(url)
    expect(languages['x-default']).toBe(languages.fr)
    // Its twin names the same pair.
    for (const address of [languages.fr, languages.en]) expect(alternates(files.get(`${address.slice(SITE.length)}index.html`)!)).toEqual(languages)
    // Each relative link leads to a file that is published, and to an anchor that exists.
    for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (/^https:/.test(href) && !href.startsWith(SITE)) continue
      const target = new URL(href, url)
      const file = target.pathname.slice(new URL(SITE).pathname.length).replace(/(^|\/)$/, '$1index.html')
      const source = file.replace(/^guide\/images\//, '../docs/wiki/images/')
      expect(files.has(file) || existsSync(join(import.meta.dirname, '../site', source)), `${path} : ${href}`).toBe(true)
      if (target.hash) expect(files.get(file), `${path} : ${href}`).toContain(` id="${decodeURIComponent(target.hash.slice(1))}"`)
    }
  })
})

describe('l’application', () => {
  it('a sa propre adresse et mène au site de présentation, même sans JavaScript', () => {
    const html = read('index.html')
    expect(one(html, /<link rel="canonical" href="([^"]+)"/g)).toBe(APP)
    expect(property(html, 'og:url')).toBe(APP)
    expect(one(html, /<noscript>([\s\S]+?)<\/noscript>/g)).toContain(`href="${SITE}"`)
    for (const url of [SITE, `${SITE}guide/`]) expect(read('src/ui/About.tsx')).toContain(`href="${url}"`)
    // The desktop application opens only the addresses of this list.
    expect(read('src-tauri/capabilities/default.json')).toContain(`{ "url": "${SITE}guide/" }`)
  })
})
