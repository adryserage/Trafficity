// What search engines and shared links read in the landing page and in the application: addresses, languages, structured data.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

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
    expect([...read('site/sitemap.xml').matchAll(/<loc>([^<]+)</g)].map((m) => m[1])).toEqual(PAGES.map(([, url]) => url))
  })
})

describe('l’application', () => {
  it('a sa propre adresse et mène au site de présentation, même sans JavaScript', () => {
    const html = read('index.html')
    expect(one(html, /<link rel="canonical" href="([^"]+)"/g)).toBe(APP)
    expect(property(html, 'og:url')).toBe(APP)
    expect(one(html, /<noscript>([\s\S]+?)<\/noscript>/g)).toContain(`href="${SITE}"`)
    expect(read('src/ui/About.tsx')).toContain(`href="${SITE}"`)
    // The desktop application opens only the addresses of this list.
    expect(read('src-tauri/capabilities/default.json')).toContain(`{ "url": "${SITE}" }`)
  })
})
