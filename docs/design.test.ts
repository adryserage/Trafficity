// DESIGN.md is the visual system of the application and of the landing page. The style sheets, the colours written in
// the code and the two versions of the document must say the same thing.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const css = stripComments(read('src/index.css'))
const page = stripComments(read('site/page.css'))
const DOCS = ['DESIGN.md', 'DESIGN.fr.md']

/** Custom properties of the first `:root` block. */
const variables = (sheet: string) => new Map([.../:root\s*\{([^}]*)\}/.exec(sheet)![1].matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)].map((m) => [m[1], m[2].trim()]))
const tokens = variables(css)
const pageTokens = variables(page)

/** Declarations of the rule whose selector list is exactly `selector`. */
function rule(sheet: string, selector: string): Map<string, string> {
  const body = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === selector)?.[2]
  expect(body, selector).toBeDefined()
  return new Map([...body!.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].map((m) => [m[1], m[2].trim()]))
}

/** The value behind `var(--x)`, or the value itself, lower case and in its long form. */
function resolve(value: string | undefined, vars: Map<string, string>): string | undefined {
  const name = /^var\((--[\w-]+)\)$/.exec(value ?? '')?.[1]
  return name ? resolve(vars.get(name), vars) : value?.toLowerCase()
}

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\([^)]*\)/gi

function sources(dir: string): string[] {
  return readdirSync(join(root, dir)).flatMap((name: string) => {
    const path = `${dir}/${name}`
    if (statSync(join(root, path)).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('échelle de texte', () => {
  it('a exactement cinq tailles', () => {
    const sizes = [...tokens].filter(([name]) => name.startsWith('--text-'))
    expect(sizes.map(([name]) => name)).toEqual(['--text-xs', '--text-s', '--text-m', '--text-l', '--text-xl'])
    expect(new Set(sizes.map(([, value]) => value)).size).toBe(5)
  })

  it('est la seule que la feuille de style utilise, hors la racine', () => {
    const used = [...css.matchAll(/(?<![\w-])(font|font-size)\s*:\s*([^;}]+)/g)].map((m) => m[2].trim())
    expect(used.filter((value) => value !== 'inherit' && !/^var\(--text-(xs|s|m|l|xl)\)$/.test(value))).toEqual(['15px'])
    expect(rule(css, ':root').get('font-size')).toBe('15px')
    for (const name of ['xs', 's', 'm', 'l', 'xl']) expect(used).toContain(`var(--text-${name})`)
  })
})

describe('couleurs', () => {
  it('aucune n’est écrite hors de :root dans index.css', () => {
    const rest = css.replace(/:root\s*\{[^}]*\}/, '')
    expect(rest.match(COLOR) ?? []).toEqual([])
    expect(rest.match(/:[^;{}]*(?<![\w-])(white|black|red|green|blue|yellow|orange|gr[ae]y)(?![\w-])/gi) ?? []).toEqual([])
  })

  it('chaque variable utilisée existe, et chaque jeton sert', () => {
    const used = new Set([...css.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1]))
    expect([...used].filter((name) => !tokens.has(name))).toEqual([])
    expect([...tokens.keys()].filter((name) => !used.has(name))).toEqual([])
  })

  it.each(DOCS)('%s nomme chaque couleur écrite dans le code', (doc) => {
    const text = read(doc).toLowerCase()
    const missing = sources('src').flatMap((path) => (read(path).match(COLOR) ?? []).filter((c) => !text.includes(`\`${c.toLowerCase()}\``)).map((c) => `${path} : ${c}`))
    expect(missing).toEqual([])
  })
})

describe.each(DOCS)('%s', (doc) => {
  const text = read(doc)

  it('donne les jetons de index.css, avec leurs valeurs', () => {
    const rows = [...text.matchAll(/^\| `(--[\w-]+)` \| `([^`]+)`/gm)].map((m) => [m[1], m[2]])
    expect(Object.fromEntries(rows)).toEqual(Object.fromEntries(tokens))
    expect(rows).toHaveLength(tokens.size)
  })

  it('décrit les trois niveaux de boutons', () => {
    for (const level of ['`button.primary`', '`button`', '`button.quiet`']) expect(text).toContain(`| ${level} |`)
  })
})

describe('règle du jaune', () => {
  it('ne sert dans l’application qu’à la sélection et à l’action principale', () => {
    const yellow = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /var\(--marking(-soft)?\)/.test(m[2])).map((m) => m[1].trim())
    expect(yellow.toSorted()).toEqual(
      ['::selection', 'button.primary', "button[aria-pressed='true']", '.picked', ".segmented-buttons label:has(:checked),\n.segmented-buttons button[aria-selected='true']", '.hour.current .bars'].toSorted(),
    )
  })

  it('ne sert pas au focus, ni dans l’application ni sur la page', () => {
    expect(rule(css, ':focus-visible').get('outline')).toBe('3px solid var(--ink)')
    const outlines = [...page.matchAll(/outline:([^;}]+)/g)].map((m) => m[1])
    expect(outlines).toEqual(['3px solid var(--fg)', '3px solid var(--fg)'])
    // On the yellow block, the light text colour of the night would be hard to see.
    expect(rule(page, '.end').get('--fg')).toBe('var(--ink)')
  })
})

describe('application et page de présentation', () => {
  it.each([
    ['--ink', '--ink'],
    ['--marking', '--yellow'],
    ['--surface', '--paper'],
    ['--radius-small', '--radius'],
  ])('%s vaut %s sur la page', (app, site) => {
    expect(pageTokens.get(site)?.toLowerCase()).toBe(tokens.get(app))
  })

  it('ont le même texte secondaire sur fond clair', () => {
    const soft = [...page.matchAll(/--soft:([^;}]+)/g)].map((m) => resolve(m[1], pageTokens))
    expect(new Set(soft.slice(1))).toEqual(new Set([tokens.get('--ink-2')]))
  })

  it('ont le même bouton principal', () => {
    const app = rule(css, 'button.primary')
    const site = rule(page, '.btn')
    expect(resolve(site.get('background'), pageTokens)).toBe(resolve(app.get('background'), tokens))
    expect(resolve(site.get('color'), pageTokens)).toBe(resolve(app.get('color'), tokens))
    expect(site.get('font-weight')).toBe(app.get('font-weight'))
    expect(resolve(site.get('border-radius'), pageTokens)).toBe(resolve(rule(css, 'button,\na.button').get('border-radius'), tokens))
  })

  it('ont le même signe devant le nom', () => {
    expect(read('site/favicon.svg')).toBe(read('public/favicon.svg'))
    expect(read('src/ui/Sidebar.tsx')).toMatch(/<h1>\s*<img src="\/favicon\.svg" alt=""[^>]*>\s*Trafficity/)
    expect(read('site/index.html')).toMatch(/<header><b><img src="favicon\.svg" alt=""[^>]*>Trafficity<\/b>/)
    expect(read('site/en/index.html')).toMatch(/<header><b><img src="\.\.\/favicon\.svg" alt=""[^>]*>Trafficity<\/b>/)
  })

  it('la carte prend l’encre, le jaune et le brun du système', () => {
    const constants = new Map([...read('src/ui/pointLayers.ts').matchAll(/export const (\w+) = '(#[0-9a-f]{6})'/g)].map((m) => [m[1], m[2]]))
    expect(constants.get('INK')).toBe(tokens.get('--ink'))
    expect(constants.get('MARKING')).toBe(tokens.get('--marking'))
    expect(constants.get('MARKING_INK')).toBe(tokens.get('--marking-ink'))
  })
})
