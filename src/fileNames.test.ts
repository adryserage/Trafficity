import { readdirSync } from 'node:fs'
import { expect, it } from 'vitest'

// Windows and macOS do not tell `a.ts` from `A.tsx` in an import. The checks of a pull request run on Linux, which does.
it('no two source files have paths that differ only in case', () => {
  const paths = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' }).filter((p) => /\.tsx?$/.test(p))
  const seen = new Map<string, string>()
  const clashes = paths.flatMap((path) => {
    const name = path.replace(/\.tsx?$/, '')
    const other = seen.get(name.toLowerCase())
    seen.set(name.toLowerCase(), name)
    return other ? [`${other}, ${name}`] : []
  })
  expect(paths.length).toBeGreaterThan(100)
  expect(clashes).toEqual([])
})
