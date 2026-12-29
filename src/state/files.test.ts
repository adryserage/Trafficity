import { afterEach, describe, expect, it, vi } from 'vitest'

vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
vi.stubGlobal('Worker', class {})

const dialog = vi.hoisted(() => ({ save: vi.fn() }))
const fs = vi.hoisted(() => ({ writeTextFile: vi.fn() }))
vi.mock('@tauri-apps/plugin-dialog', () => dialog)
vi.mock('@tauri-apps/plugin-fs', () => fs)

const { openProjectFile, saveProjectFile, saveUnreadableFile } = await import('./files')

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

describe('fichier de la copie illisible', () => {
  /** A damaged project: fields that the usual save would drop are kept. */
  const value = { sectors: [{ id: 'a' }], groups: 'abîmé', extra: 1 }
  const content = { format: 'trafficity', version: 2, project: value }
  afterEach(() => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) })
    vi.stubGlobal('document', undefined)
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('se télécharge dans le navigateur, sous un nom distinct', async () => {
    const link = { href: '', download: '', click: vi.fn() }
    vi.stubGlobal('document', { createElement: () => link })
    let blob: Blob | undefined
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => ((blob = b as Blob), 'blob:copie'))
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    await expect(saveUnreadableFile(value)).resolves.toBe(true)
    expect(link).toMatchObject({ href: 'blob:copie', download: 'projet-illisible.trafficity' })
    expect(link.click).toHaveBeenCalled()
    expect(JSON.parse(await blob!.text())).toEqual(content)
  })

  it('s’écrit dans l’application de bureau au chemin choisi, et pas si la personne annule', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} })
    dialog.save.mockResolvedValueOnce('/choisi.trafficity')
    await expect(saveUnreadableFile(value)).resolves.toBe(true)
    expect(dialog.save).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: 'projet-illisible.trafficity' }))
    expect(fs.writeTextFile).toHaveBeenLastCalledWith('/choisi.trafficity', JSON.stringify(content))
    fs.writeTextFile.mockClear()
    dialog.save.mockResolvedValueOnce(null)
    await expect(saveUnreadableFile(value)).resolves.toBe(false)
    await expect(saveProjectFile({ sectors: [], groups: [], activeId: null, params: {} as never, calibrate: true })).resolves.toBe(false)
    expect(dialog.save).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: 'projet.trafficity' }))
    expect(fs.writeTextFile).not.toHaveBeenCalled()
  })
})
