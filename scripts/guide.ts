// Builds the website published on GitHub Pages: the landing page of site/, plus one page per file of docs/wiki/,
// the single source of the guide. The same files are copied to the GitHub wiki (.github/workflows/pages.yml).
// Usage: node scripts/guide.ts <output folder>
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Marked } from 'marked'

const SITE = 'https://adryserage.github.io/Trafficity/'
const REPO = 'https://github.com/adryserage/Trafficity'
const root = join(import.meta.dirname, '..')
const wiki = join(root, 'docs/wiki')

const WORDS = {
  fr: { locale: 'fr_CA', lang: 'fr-CA', guide: 'Guide de Trafficity', other: 'English', source: 'Code source', start: 'Essayer', pages: 'Pages du guide', fix: 'Corriger cette page', table: 'Tableau', share: 'partage.png' },
  en: { locale: 'en_CA', lang: 'en-CA', guide: 'Trafficity guide', other: 'Français', source: 'Source code', start: 'Try it', pages: 'Pages of the guide', fix: 'Fix this page', table: 'Table', share: 'partage-en.png' },
}
type Lang = keyof typeof WORDS

const langOf = (name: string): Lang => (name.startsWith('fr-') ? 'fr' : 'en')
/** Address of a wiki page on the site, from its root: `fr-Le-modele` is `guide/le-modele/`. */
export const pathOf = (name: string) => {
  const home = name === 'Home' || name === 'fr-Accueil'
  return `${langOf(name) === 'en' ? 'en/' : ''}guide/${home ? '' : `${name.replace(/^fr-/, '').toLowerCase()}/`}`
}

const attribute = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

/** GitHub's anchor of a heading; a repeated one gets -1, -2… */
function anchors() {
  const seen = new Map<string, number>()
  return (heading: string) => {
    const base = heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    return n === 0 ? base : `${base}-${n}`
  }
}

/** Markdown to HTML for the page `name`; `up` leads from its address to the root of the site. */
function render(markdown: string, name: string, up: string): string {
  const anchor = anchors()
  let tables = 0
  const marked = new Marked({
    walkTokens(token) {
      // In French, the space before a double sign does not break.
      if (token.type === 'text' && langOf(name) === 'fr') token.text = (token.text as string).replace(/ (?=[:;?!»%])/g, '\u00a0').replace(/« /g, '«\u00a0')
    },
    renderer: {
      heading({ tokens, depth, text }) {
        return `<h${depth} id="${anchor(text)}">${this.parser.parseInline(tokens)}</h${depth}>\n`
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens)
        if (/^[a-z]+:/i.test(href)) return `<a href="${attribute(href)}">${text}</a>`
        const [page, hash] = href.split('#')
        const target = page ? `${up}${pathOf(page)}` : ''
        return `<a href="${target}${hash ? `#${hash}` : ''}"${page === name ? ' aria-current="page"' : ''}>${text}</a>`
      },
      image({ href, text }) {
        const png = readFileSync(join(wiki, href))
        const src = `${up}guide/${href}`
        return `<a href="${src}"><img src="${src}" alt="${attribute(text)}" width="${png.readUInt32BE(16)}" height="${png.readUInt32BE(20)}" loading="lazy"></a>`
      },
    },
  })
  return (marked.parse(markdown) as string)
    .replaceAll('<table>', () => `<div class="scroll" role="region" aria-label="${WORDS[langOf(name)].table} ${++tables}" tabindex="0"><table>`)
    .replaceAll('</table>', '</table></div>')
    .replaceAll('<pre>', '<pre tabindex="0">')
}

function page(name: string, menu: string): string {
  const parts = /^\[[^\]]+\]\(([^)]+)\)\n\n<!-- (.+) -->\n\n(# (.+)\n[^]*)$/.exec(readFileSync(join(wiki, `${name}.md`), 'utf8'))
  if (!parts) throw new Error(`${name}.md : il faut, dans l'ordre, le lien vers la jumelle, la description en commentaire et le titre.`)
  const [, twin, about, body, heading] = parts
  const lang = langOf(name)
  const words = WORDS[lang]
  const path = pathOf(name)
  const up = '../'.repeat(path.split('/').length - 1)
  const title = attribute(heading === words.guide ? heading : `${heading} | ${words.guide}`)
  const description = attribute(about)
  const french = SITE + pathOf(lang === 'fr' ? name : twin)
  const english = SITE + pathOf(lang === 'en' ? name : twin)
  return `<!doctype html>
<html lang="${words.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:site_name" content="Trafficity">
<meta property="og:type" content="article">
<meta property="og:url" content="${SITE}${path}">
<meta property="og:locale" content="${words.locale}">
<meta property="og:image" content="${SITE}${words.share}">
<meta name="twitter:card" content="summary_large_image">
<link rel="canonical" href="${SITE}${path}">
<link rel="alternate" hreflang="fr" href="${french}">
<link rel="alternate" hreflang="en" href="${english}">
<link rel="alternate" hreflang="x-default" href="${french}">
<link rel="icon" href="${up}favicon.svg">
<link rel="preload" href="${up}public-sans-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${up}page.css">
<link rel="stylesheet" href="${up}guide.css">
</head>
<body class="day">
<header><b><a href="${up}${lang === 'en' ? 'en/' : ''}"><img src="${up}favicon.svg" alt="" width="22" height="22">Trafficity</a></b><a href="#pages">${words.pages}</a><a href="${up}${pathOf(twin)}" lang="${langOf(twin)}" hreflang="${langOf(twin)}">${words.other}</a><a href="${REPO}">${words.source}</a><a href="https://trafficity-quebec.vercel.app/">${words.start}</a></header>
<div class="guide">
<main>
${render(body, name, up)}<p class="fix"><a href="${REPO}/edit/main/docs/wiki/${name}.md">${words.fix}</a></p>
</main>
<nav id="pages" aria-label="${words.pages}">
${render(menu, name, up)}</nav>
</div>
</body>
</html>
`
}

/** Every generated file, by its path in the site. */
export function guide(): Map<string, string> {
  const names = readdirSync(wiki).filter((file) => /^[^_].*\.md$/.test(file)).map((file) => file.slice(0, -3))
  const [en, fr] = readFileSync(join(wiki, '_Sidebar.md'), 'utf8').split('\n---\n')
  const files = new Map(names.map((name) => [`${pathOf(name)}index.html`, page(name, langOf(name) === 'fr' ? fr : en)]))
  const addresses = ['', 'en/', ...names.map(pathOf).toSorted()]
  files.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${addresses.map((path) => `<url><loc>${SITE}${path}</loc></url>`).join('')}</urlset>\n`)
  return files
}

const out = process.argv[2]
if (process.argv[1] === import.meta.filename) {
  if (!out) throw new Error('Usage : node scripts/guide.ts <dossier de sortie>')
  cpSync(join(root, 'site'), out, { recursive: true })
  cpSync(join(wiki, 'images'), join(out, 'guide/images'), { recursive: true })
  for (const [path, html] of guide()) {
    mkdirSync(dirname(join(out, path)), { recursive: true })
    writeFileSync(join(out, path), html)
  }
}
