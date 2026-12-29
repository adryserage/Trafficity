import { afterEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.stubGlobal('Worker', class {})

const { openProjectFile } = await import('./files')

/** Answers the browser's file picker with `file`, or with nothing chosen. */
function pick(file: { text: () => Promise<string> } | undefined) {
  const input = { files: file ? [file] : [], onchange: () => {}, click: () => input.onchange() }
  vi.stubGlobal('document', { createElement: () => input })
}

describe('openProjectFile in the browser', () => {
  afterEach(() => void vi.stubGlobal('document', undefined))

  it.each(['pas du JSON', '{}', '{"format":"trafficity","version":1,"project":{"sectors":[]}}'])('rejects with the reason when the file is not a usable project: %s', async (text) => {
    pick({ text: async () => text })
    await expect(Promise.race([openProjectFile(), new Promise((resolve) => setTimeout(resolve, 200, 'no answer'))])).rejects.toThrow(/projet/)
  })

  it('rejects when the file cannot be read, and gives null when none is chosen', async () => {
    pick({ text: () => Promise.reject(new Error('illisible')) })
    await expect(openProjectFile()).rejects.toThrow('illisible')
    pick(undefined)
    await expect(openProjectFile()).resolves.toBeNull()
  })
})
